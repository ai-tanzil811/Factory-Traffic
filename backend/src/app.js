const Fastify = require("fastify");
const { createHash, randomUUID, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const helmet = require("@fastify/helmet");
const rateLimit = require("@fastify/rate-limit");
const Database = require("better-sqlite3");
const { JunctionDomain, DIRECTIONS, VEHICLE_PRIORITY, ensureSafeJunction, redAll } = require("./domain");
const { openDatabase } = require("./database");
const { getDatabasePath } = require("./config");
const { createLiveBackupBuffer, restoreBackup, validateBackupFile, MAX_BACKUP_BYTES } = require("./backup");

const EVENT_TYPES = ["VEHICLE_ARRIVED", "VEHICLE_CLEARED"];
const CONTROLLER_STATUSES = ["ACK", "NACK", "OFFLINE", "DELAYED_ACK"];
const MODES = ["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED", "FAIL_SAFE"];
const JUNCTION_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const junctionParamsSchema = {
  type: "object",
  required: ["id"],
  properties: {
    id: { type: "string", minLength: 1, maxLength: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]*$" }
  }
};

function createApp({
  filename = undefined,
  logger = false,
  apiToken = process.env.API_TOKEN,
  corsOrigins = process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:8443"
} = {}) {
  if (process.env.NODE_ENV === "production" && Buffer.byteLength(apiToken || "") < 32) {
    throw new Error("Production requires API_TOKEN to contain at least 32 bytes");
  }

  const app = Fastify({
    logger,
    bodyLimit: 1024 * 1024,
    ajv: { customOptions: { removeAdditional: false } }
  });
  const databaseFilename = filename || getDatabasePath();
  const resolvedDbPath = databaseFilename === ":memory:"
    ? ":memory:"
    : path.resolve(databaseFilename);
  const workingDir = resolvedDbPath === ":memory:" ? os.tmpdir() : path.dirname(resolvedDbPath);

  let db = openDatabase(databaseFilename);
  const junctions = new Map();
  const allowedOrigins = new Set((Array.isArray(corsOrigins) ? corsOrigins : corsOrigins.split(","))
    .map(origin => origin.trim()).filter(Boolean));
  const expectedTokenDigest = apiToken ? createHash("sha256").update(apiToken).digest() : null;

  let isClosing = false;
  let restoreInProgress = false;
  let workerActive = true;
  let lastWorkerTickAt = Date.now();

  function persist(junction) {
    junction.updated_at = Date.now();
    junction.version += 1;
    db.prepare(`
      INSERT INTO junctions (id, name, state_json, version, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, state_json=excluded.state_json,
        version=excluded.version, updated_at=excluded.updated_at
    `).run(junction.id, junction.name, JSON.stringify(junction), junction.version, junction.updated_at);
  }

  function audit(junctionId, entry) {
    db.prepare(`
      INSERT INTO audit_log
      (junction_id, event_type, direction, mode, from_state, to_state, desired_state, actual_state, reason, payload, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      junctionId, entry.event_type, entry.direction ?? null, entry.mode ?? null,
      entry.from_state ?? null, entry.to_state ?? null,
      entry.desired_state ? JSON.stringify(entry.desired_state) : null,
      entry.actual_state ? JSON.stringify(entry.actual_state) : null,
      entry.reason ?? null, entry.payload ? JSON.stringify(entry.payload) : null,
      Date.now()
    );
  }

  function persistAndAudit(junction, entry, snapshot = structuredClone(junction), persistAdditional = () => {}) {
    try {
      ensureSafeJunction(junction);
      db.transaction(() => {
        persist(junction);
        persistAdditional();
        audit(junction.id, entry);
      })();
    } catch (error) {
      for (const key of Object.keys(junction)) delete junction[key];
      Object.assign(junction, snapshot);
      throw error;
    }
  }

  function mutateAndRecord(junction, mutation, makeAuditEntry, persistAdditional = () => {}) {
    const snapshot = structuredClone(junction);
    try {
      const result = mutation();
      persistAndAudit(junction, makeAuditEntry(result), snapshot, () => persistAdditional(result));
      return result;
    } catch (error) {
      for (const key of Object.keys(junction)) delete junction[key];
      Object.assign(junction, snapshot);
      throw error;
    }
  }

  function loadJunction(row) {
    const state = JSON.parse(row.state_json);
    if (state.transition_phase !== "GREEN") {
      state.transition_phase = "ALL_RED";
      state.phase_ends_at = null;
      state.pending_axis = null;
      state.pending_controller_command = null;
      state.mode = "FAIL_SAFE";
      state.controller_status = "DEGRADED";
      state.desired_state = redAll();
      const now = Date.now();
      state.pending_controller_command = {
        command_id: randomUUID(),
        desired_state: { ...state.desired_state },
        issued_at: now,
        timeout_at: now + 30000
      };
      state.version += 1;
      db.transaction(() => {
        db.prepare("UPDATE junctions SET state_json=?, version=?, updated_at=? WHERE id=?")
          .run(JSON.stringify(state), state.version, Date.now(), row.id);
        audit(row.id, {
          event_type: "CRASH_RECOVERY",
          mode: "FAIL_SAFE",
          desired_state: state.desired_state,
          actual_state: state.actual_state,
          reason: "Interrupted transition restored with an ALL_RED request"
        });
      })();
    }
    ensureSafeJunction(state);
    junctions.set(row.id, state);
  }

  function loadAllJunctionsFromDb() {
    junctions.clear();
    for (const row of db.prepare("SELECT id, name, state_json FROM junctions").all()) {
      loadJunction(row);
    }
  }

  loadAllJunctionsFromDb();

  function getJunction(id) {
    const junction = junctions.get(id);
    if (!junction) {
      const error = new Error("Junction not found");
      error.statusCode = 404;
      throw error;
    }
    return junction;
  }

  function validateTelemetry(event) {
    if (!event || typeof event !== "object" || Array.isArray(event)) return "A JSON object is required";
    const required = ["event_id", "event_type", "junction_id", "vehicle_id", "vehicle_type", "sequence_no", "timestamp", "direction"];
    const missing = required.filter(key => event[key] === undefined || event[key] === "");
    if (missing.length) return `Missing fields: ${missing.join(", ")}`;
    if (["event_id", "junction_id", "vehicle_id"].some(key => typeof event[key] !== "string" || !event[key].trim() || event[key].length > 128)) {
      return "event_id, junction_id, and vehicle_id must be non-empty strings (128 chars max)";
    }
    if (!EVENT_TYPES.includes(event.event_type)) return "Invalid event_type";
    if (!DIRECTIONS.includes(event.direction)) return "Invalid direction";
    if (!Object.prototype.hasOwnProperty.call(VEHICLE_PRIORITY, event.vehicle_type)) return "Invalid vehicle_type";
    if (!Number.isSafeInteger(event.sequence_no) || event.sequence_no < 0) return "sequence_no must be a non-negative integer";
    if (typeof event.timestamp !== "string" || Number.isNaN(Date.parse(event.timestamp))) return "timestamp must be a valid date-time";
    return null;
  }

  app.register(helmet);
  app.register(rateLimit, {
    max: 300,
    timeWindow: "1 minute",
    keyGenerator: request => {
      const identityKey = request.headers["x-rate-limit-key"];
      return typeof identityKey === "string" && /^[a-f0-9]{64}$/.test(identityKey)
        ? identityKey
        : request.ip;
    }
  });

  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && (allowedOrigins.has("*") || allowedOrigins.has(origin))) {
      reply.header("access-control-allow-origin", allowedOrigins.has("*") ? "*" : origin);
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
      reply.header("access-control-allow-headers", "Content-Type, Authorization, X-Request-Id");
      if (!allowedOrigins.has("*")) reply.header("vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
    const requestPath = request.url.split("?")[0];
    if (requestPath.startsWith("/api/") && expectedTokenDigest) {
      const authorization = request.headers.authorization || "";
      const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      const suppliedDigest = createHash("sha256").update(suppliedToken).digest();
      if (!suppliedToken || !timingSafeEqual(suppliedDigest, expectedTokenDigest)) {
        return reply.code(401).send({
          error: "Unauthorized",
          message: "A valid service token is required",
          statusCode: 401
        });
      }
    }
    if (restoreInProgress && requestPath.startsWith("/api/")) {
      return reply.code(503).send({
        error: "RestoreInProgress",
        message: "Database restore is in progress; retry shortly",
        statusCode: 503
      });
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("Cache-Control", "no-store, no-cache, must-revalidate");
    reply.header("Pragma", "no-cache");
    return payload;
  });

  app.setErrorHandler((error, request, reply) => {
    if (error.validation) {
      return reply.status(400).send({
        error: "ValidationError",
        message: error.message || "Invalid request payload",
        statusCode: 400
      });
    }
    const statusCode = Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode < 600
      ? error.statusCode : 500;
    if (statusCode >= 500) request.log.error({ err: error }, "Request failed");
    reply.status(statusCode).send({
      error: statusCode < 500 ? "RequestError" : "InternalError",
      message: statusCode < 500 ? error.message : "An unexpected server error occurred",
      statusCode
    });
  });

  app.get("/health", async () => ({ status: "ok", timestamp: new Date().toISOString() }));
  app.get("/health/live", async () => ({ status: isClosing ? "shutting_down" : "ok" }));
  app.get("/health/ready", async (request, reply) => {
    if (isClosing) {
      return reply.code(503).send({ status: "shutting_down", db: "closed", worker: "stopped" });
    }
    if (restoreInProgress) {
      return reply.code(503).send({ status: "restoring", db: "busy", worker: "paused" });
    }
    try {
      if (!db || !db.open) {
        return reply.code(503).send({ status: "unhealthy", db: "closed", worker: workerActive ? "ok" : "stopped" });
      }
      const checkedAt = Date.now();
      db.transaction(() => {
        db.prepare(`
          INSERT INTO service_meta (key, value, updated_at)
          VALUES ('health_probe', 'ok', ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
        `).run(checkedAt);
        const row = db.prepare("SELECT value FROM service_meta WHERE key = 'health_probe'").get();
        if (!row || row.value !== "ok") {
          throw new Error("Health probe read verification failed");
        }
      })();
      const workerStalled = !workerActive || (checkedAt - lastWorkerTickAt > 5000);
      if (workerStalled) {
        return reply.code(503).send({ status: "unhealthy", db: "ok", worker: "stalled" });
      }
      return {
        status: "ready",
        db: "ok",
        worker: workerErrors.size > 0 ? "degraded" : "ok",
        junctions: junctions.size
      };
    } catch (error) {
      request.log.error({ err: error }, "Readiness check failed");
      return reply.code(503).send({ status: "unhealthy", db: "error", worker: workerActive ? "ok" : "stopped" });
    }
  });

  app.get("/api/junctions", async () => ({
    junctions: [...junctions.values()].map(({ id, name, mode, controller_status }) =>
      ({ id, name, mode, controller_status }))
  }));

  app.post("/api/junctions", {
    schema: {
      body: {
        type: "object",
        required: ["id", "name"],
        additionalProperties: false,
        properties: {
          id: { type: "string", minLength: 1, maxLength: 80 },
          name: { type: "string", minLength: 1, maxLength: 160 }
        }
      }
    }
  }, async (request, reply) => {
    const rawId = request.body.id.trim();
    const rawName = request.body.name.trim();
    if (!rawId || rawId.length > 64 || !JUNCTION_ID_REGEX.test(rawId) || !rawName || rawName.length > 120) {
      reply.code(400);
      return { error: "ValidationError", message: "id and name must be valid strings (id: 64 chars, name: 120 chars max)", statusCode: 400 };
    }
    if (junctions.has(rawId)) {
      reply.code(409);
      return { error: "Conflict", message: "Junction already exists", statusCode: 409 };
    }
    const junction = JunctionDomain.create({ id: rawId, name: rawName });
    junction.phase_ends_at = Date.now() + 2000;
    junctions.set(junction.id, junction);
    try {
      persistAndAudit(junction, {
        event_type: "JUNCTION_CREATED",
        mode: junction.mode,
        reason: "Junction initialized in ALL_RED"
      });
    } catch (error) {
      junctions.delete(junction.id);
      throw error;
    }
    return reply.code(201).send(junction);
  });

  app.get("/api/junctions/:id/state", {
    schema: { params: junctionParamsSchema }
  }, async request => getJunction(request.params.id));

  app.post("/api/telemetry/events", {
    attachValidation: true,
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      body: {
        type: "object",
        required: ["event_id", "event_type", "junction_id", "vehicle_id", "vehicle_type", "sequence_no", "timestamp", "direction"],
        additionalProperties: false,
        properties: {
          event_id: { type: "string", minLength: 1, maxLength: 128 },
          event_type: { type: "string", enum: EVENT_TYPES },
          junction_id: { type: "string", minLength: 1, maxLength: 64 },
          vehicle_id: { type: "string", minLength: 1, maxLength: 128 },
          vehicle_type: { type: "string", enum: Object.keys(VEHICLE_PRIORITY) },
          sequence_no: { type: "integer", minimum: 0 },
          timestamp: { type: "string", minLength: 1, maxLength: 64 },
          direction: { type: "string", enum: DIRECTIONS }
        }
      }
    }
  }, async (request, reply) => {
    const event = request.body;
    const validationError = request.validationError
      ? (validateTelemetry(event) || request.validationError.message)
      : validateTelemetry(event);
    if (validationError) {
      if (typeof event?.junction_id === "string" && junctions.has(event.junction_id)) {
        const junction = getJunction(event.junction_id);
        audit(junction.id, {
          event_type: "EVENT_REJECTED",
          direction: DIRECTIONS.includes(event.direction) ? event.direction : null,
          mode: junction.mode,
          reason: validationError,
          payload: event
        });
      }
      reply.code(400);
      return { error: "ValidationError", message: validationError, statusCode: 400 };
    }
    const junction = getJunction(event.junction_id);
    const duplicate = db.prepare(
      "SELECT status FROM processed_events WHERE junction_id=? AND event_id=?"
    ).get(junction.id, event.event_id);
    if (duplicate) {
      audit(junction.id, {
        event_type: "EVENT_DUPLICATE",
        direction: event.direction,
        mode: junction.mode,
        reason: "Previously processed event_id ignored",
        payload: event
      });
      return { status: "duplicate", event_id: event.event_id };
    }
    if (event.event_type === "VEHICLE_ARRIVED" && junction.queues[event.direction].length >= 10000) {
      reply.code(429);
      return { error: "QueueCapacityExceeded", message: "The lane queue reached its safe in-memory limit", statusCode: 429 };
    }

    const previous = junction.processed_sequence[event.direction] ?? 0;
    if (event.sequence_no < previous) {
      db.transaction(() => {
        db.prepare(
          "INSERT INTO processed_events (junction_id,event_id,status,payload_json,timestamp) VALUES (?,?,?,?,?)"
        ).run(junction.id, event.event_id, "stale", JSON.stringify(event), Date.now());
        audit(junction.id, {
          event_type: "EVENT_STALE",
          direction: event.direction,
          mode: junction.mode,
          reason: "Out-of-order sequence number",
          payload: event
        });
      })();
      return { status: "stale", event_id: event.event_id };
    }

    let fromMode;
    const outcome = mutateAndRecord(
      junction,
      () => {
        fromMode = junction.mode;
        const domain = new JunctionDomain(junction);
        return event.event_type === "VEHICLE_ARRIVED"
          ? domain.addArrival(event) : domain.clearVehicle(event);
      },
      result => ({
        event_type: event.event_type,
        direction: event.direction,
        mode: junction.mode,
        from_state: fromMode,
        to_state: junction.mode,
        desired_state: junction.desired_state,
        actual_state: junction.actual_state,
        reason: "Telemetry accepted",
        payload: event
      }),
      result => db.prepare(
        "INSERT INTO processed_events (junction_id,event_id,status,payload_json,timestamp) VALUES (?,?,?,?,?)"
      ).run(junction.id, event.event_id, result.status, JSON.stringify(event), Date.now())
    );
    return { status: outcome.status, event_id: event.event_id, state: junction };
  });

  app.post("/api/junctions/:id/commands", {
    schema: {
      params: junctionParamsSchema,
      body: {
        type: "object",
        required: ["type"],
        additionalProperties: false,
        properties: {
          type: { type: "string", enum: ["MANUAL_GREEN_REQUEST", "RETURN_TO_AUTOMATIC"] },
          direction: { type: "string", enum: DIRECTIONS }
        }
      }
    }
  }, async (request, reply) => {
    const junction = getJunction(request.params.id);
    const command = request.body;
    if (command.type === "MANUAL_GREEN_REQUEST" && !DIRECTIONS.includes(command.direction)) {
      reply.code(400);
      return { error: "ValidationError", message: "Invalid direction", statusCode: 400 };
    }
    mutateAndRecord(
      junction,
      () => {
        const domain = new JunctionDomain(junction);
        if (command.type === "RETURN_TO_AUTOMATIC") domain.returnToAutomatic();
        else domain.manualGreen(command.direction);
      },
      () => ({
        event_type: "COMMAND",
        direction: command.direction ?? null,
        mode: junction.mode,
        desired_state: junction.desired_state,
        actual_state: junction.actual_state,
        reason: command.type,
        payload: command
      })
    );
    return { status: "accepted", state: junction };
  });

  app.post("/api/controller/ack", {
    schema: {
      body: {
        type: "object",
        required: ["junction_id", "status", "command_id"],
        additionalProperties: false,
        properties: {
          junction_id: { type: "string", minLength: 1, maxLength: 64 },
          status: { type: "string", enum: CONTROLLER_STATUSES },
          command_id: { type: "string", minLength: 1, maxLength: 128 }
        }
      }
    }
  }, async (request, reply) => {
    const { junction_id, status, command_id } = request.body;
    const junction = getJunction(junction_id);
    const result = mutateAndRecord(
      junction,
      () => new JunctionDomain(junction).controllerResponse(status, command_id),
      response => ({
        event_type: "CONTROLLER_RESPONSE",
        mode: junction.mode,
        desired_state: junction.desired_state,
        actual_state: junction.actual_state,
        reason: status === "ACK" && response.status === "stale" ? "STALE_ACK_IGNORED" : status,
        payload: { command_id }
      })
    );
    if (result.status === "stale") {
      reply.code(409);
      return { error: "StaleControllerResponse", message: result.message, statusCode: 409 };
    }
    return { ...result, state: junction };
  });

  app.get("/api/junctions/:id/history", {
    schema: {
      params: junctionParamsSchema,
      querystring: {
        type: "object",
        additionalProperties: false,
        properties: {
          event_type: { type: "string", maxLength: 64, pattern: "^[A-Z0-9_]*$" },
          direction: { type: "string", enum: ["", ...DIRECTIONS] },
          mode: { type: "string", enum: ["", ...MODES] },
          limit: { type: "integer", minimum: 1, maximum: 500 }
        }
      }
    }
  }, async request => {
    getJunction(request.params.id);
    const clauses = ["junction_id = ?"];
    const params = [request.params.id];
    for (const [key, column] of [["event_type", "event_type"], ["direction", "direction"], ["mode", "mode"]]) {
      if (request.query[key]) {
        clauses.push(`${column} = ?`);
        params.push(request.query[key]);
      }
    }
    params.push(Math.max(1, Math.min(Number(request.query.limit) || 100, 500)));
    const rows = db.prepare(
      `SELECT * FROM audit_log WHERE ${clauses.join(" AND ")} ORDER BY id DESC LIMIT ?`
    ).all(...params);
    return { history: rows.map(row => ({
      ...row,
      desired_state: row.desired_state ? JSON.parse(row.desired_state) : null,
      actual_state: row.actual_state ? JSON.parse(row.actual_state) : null,
      payload: row.payload ? JSON.parse(row.payload) : null
    })) };
  });

  app.get("/api/system/backup", {
    config: { rateLimit: { max: 20, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    const { buffer } = await createLiveBackupBuffer(db, workingDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    reply.header("Content-Type", "application/octet-stream");
    reply.header("Content-Disposition", `attachment; filename="factory-traffic-backup-${stamp}.db"`);
    return reply.send(buffer);
  });

  app.post("/api/system/restore", {
    bodyLimit: 4 * 1024 * 1024,
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: {
      body: {
        type: "object",
        required: ["data_base64"],
        additionalProperties: false,
        properties: {
          filename: { type: "string", maxLength: 255 },
          data_base64: { type: "string", minLength: 16, maxLength: 4 * 1024 * 1024 }
        }
      }
    }
  }, async (request, reply) => {
    const { filename: uploadedName = "backup.db", data_base64: dataBase64 } = request.body;
    const normalizedBase64 = dataBase64.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalizedBase64) || normalizedBase64.length % 4 !== 0) {
      return reply.code(400).send({
        error: "ValidationError",
        message: "Backup payload must be valid base64 data",
        statusCode: 400
      });
    }
    const decoded = Buffer.from(normalizedBase64, "base64");
    if (decoded.length < 100 || decoded.length > MAX_BACKUP_BYTES) {
      return reply.code(400).send({
        error: "ValidationError",
        message: "Backup file size is outside valid bounds",
        statusCode: 400
      });
    }

    const stagingDir = path.join(workingDir, ".tmp-restore");
    fs.mkdirSync(stagingDir, { recursive: true });
    const stagingPath = path.join(stagingDir, `restore-${process.pid}-${randomUUID()}.db`);
    restoreInProgress = true;
    try {
      fs.writeFileSync(stagingPath, decoded, { mode: 0o600 });
      let summary;
      try {
        summary = validateBackupFile(stagingPath);
      } catch (validationErr) {
        return reply.code(400).send({
          error: "InvalidBackup",
          message: validationErr.message,
          statusCode: 400
        });
      }

      if (resolvedDbPath === ":memory:") {
        const sourceDb = new Database(stagingPath, { readonly: true, fileMustExist: true });
        try {
          const restoredJunctions = sourceDb.prepare("SELECT id, name, state_json, version, updated_at FROM junctions").all();
          const restoredEvents = sourceDb.prepare("SELECT junction_id, event_id, status, payload_json, timestamp FROM processed_events").all();
          const restoredAudit = sourceDb.prepare("SELECT junction_id, event_type, direction, mode, from_state, to_state, desired_state, actual_state, reason, payload, timestamp FROM audit_log").all();
          db.transaction(() => {
            db.exec("DELETE FROM junctions; DELETE FROM processed_events; DELETE FROM audit_log;");
            const insertJunction = db.prepare("INSERT INTO junctions (id, name, state_json, version, updated_at) VALUES (?, ?, ?, ?, ?)");
            for (const row of restoredJunctions) insertJunction.run(row.id, row.name, row.state_json, row.version, row.updated_at);
            const insertEvent = db.prepare("INSERT INTO processed_events (junction_id, event_id, status, payload_json, timestamp) VALUES (?, ?, ?, ?, ?)");
            for (const row of restoredEvents) insertEvent.run(row.junction_id, row.event_id, row.status, row.payload_json, row.timestamp);
            const insertAudit = db.prepare("INSERT INTO audit_log (junction_id, event_type, direction, mode, from_state, to_state, desired_state, actual_state, reason, payload, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
            for (const row of restoredAudit) insertAudit.run(row.junction_id, row.event_type, row.direction, row.mode, row.from_state, row.to_state, row.desired_state, row.actual_state, row.reason, row.payload, row.timestamp);
          })();
        } finally {
          sourceDb.close();
        }
      } else {
        try {
          db.pragma("wal_checkpoint(TRUNCATE)");
        } catch (err) {
          request.log.warn({ err }, "Pre-restore WAL checkpoint failed");
        }
        db.close();
        await restoreBackup(stagingPath, resolvedDbPath);
        db = openDatabase(filename);
      }

      loadAllJunctionsFromDb();
      db.transaction(() => {
        for (const junction of junctions.values()) {
          audit(junction.id, {
            event_type: "BACKUP_RESTORED",
            mode: junction.mode,
            desired_state: junction.desired_state,
            actual_state: junction.actual_state,
            reason: `Database restored from ${path.basename(uploadedName)}`
          });
        }
      })();

      return {
        status: "restored",
        junctions_count: summary.junctionCount,
        audit_count: summary.auditCount
      };
    } finally {
      restoreInProgress = false;
      for (const suffix of ["", "-wal", "-shm"]) {
        const candidate = `${stagingPath}${suffix}`;
        if (fs.existsSync(candidate)) fs.rmSync(candidate, { force: true });
      }
    }
  });

  const workerErrors = new Set();
  const worker = setInterval(() => {
    lastWorkerTickAt = Date.now();
    if (isClosing || restoreInProgress) return;
    try {
      const now = Date.now();
      for (const junction of junctions.values()) {
        try {
          let domain = new JunctionDomain(junction);
          if (junction.pending_controller_command?.timeout_at <= now) {
            const commandId = junction.pending_controller_command.command_id;
            mutateAndRecord(
              junction,
              () => domain.controllerResponse("OFFLINE", commandId),
              () => ({
                event_type: "CONTROLLER_TIMEOUT",
                mode: junction.mode,
                desired_state: junction.desired_state,
                actual_state: junction.actual_state,
                reason: "Controller did not acknowledge within 30 seconds"
              })
            );
            domain = new JunctionDomain(junction);
          }
          if (junction.mode === "MANUAL" && junction.manual_expires_at <= now) {
            mutateAndRecord(
              junction,
              () => domain.returnToAutomatic(),
              () => ({
                event_type: "MANUAL_EXPIRED",
                mode: junction.mode,
                reason: "60-second manual override expired"
              })
            );
            domain = new JunctionDomain(junction);
          }
          const transitionDue = junction.phase_ends_at !== null
            && junction.phase_ends_at <= now
            && (junction.transition_phase === "YELLOW"
              || (junction.transition_phase === "ALL_RED" && junction.pending_axis));
          if (transitionDue && !junction.pending_controller_command && junction.mode !== "FAIL_SAFE") {
            mutateAndRecord(
              junction,
              () => domain.advanceTransition(now),
              () => ({
                event_type: "TRANSITION_PHASE",
                mode: junction.mode,
                desired_state: junction.desired_state,
                actual_state: junction.actual_state,
                reason: junction.transition_phase
              })
            );
            domain = new JunctionDomain(junction);
          }
          const beforeSchedule = structuredClone(junction);
          domain.schedule(now);
          if (JSON.stringify(beforeSchedule) !== JSON.stringify(junction)) {
            persistAndAudit(junction, {
              event_type: "COMMAND",
              mode: junction.mode,
              desired_state: junction.desired_state,
              actual_state: junction.actual_state,
              reason: "Automatic scheduling"
            }, beforeSchedule);
          }
          workerErrors.delete(junction.id);
        } catch (error) {
          if (!workerErrors.has(junction.id)) {
            app.log.error({ err: error, junctionId: junction.id }, "Junction worker failed");
            workerErrors.add(junction.id);
          }
        }
      }
    } catch (error) {
      app.log.error({ err: error }, "Worker loop iteration failed");
    }
  }, 250).unref();

  app.addHook("onClose", async () => {
    isClosing = true;
    workerActive = false;
    clearInterval(worker);
    if (db && db.open) {
      if (resolvedDbPath !== ":memory:") {
        try {
          db.pragma("wal_checkpoint(TRUNCATE)");
        } catch (error) {
          app.log.warn({ err: error }, "SQLite WAL checkpoint on close failed");
        }
      }
      db.close();
    }
  });
  return app;
}

module.exports = { createApp };
