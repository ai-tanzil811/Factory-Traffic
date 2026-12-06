const Fastify = require("fastify");
const { randomUUID, timingSafeEqual } = require("node:crypto");
const helmet = require("@fastify/helmet");
const rateLimit = require("@fastify/rate-limit");
const { JunctionDomain, DIRECTIONS, VEHICLE_PRIORITY, ensureSafeJunction, redAll } = require("./domain");
const { openDatabase } = require("./database");

const EVENT_TYPES = ["VEHICLE_ARRIVED", "VEHICLE_CLEARED"];
const CONTROLLER_STATUSES = ["ACK", "NACK", "OFFLINE", "DELAYED_ACK"];

function createApp({
  filename = undefined,
  logger = false,
  apiToken = process.env.API_TOKEN,
  corsOrigins = process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:8443"
} = {}) {
  const app = Fastify({ logger, bodyLimit: 1024 * 1024 });
  const db = openDatabase(filename);
  const junctions = new Map();
  const allowedOrigins = new Set((Array.isArray(corsOrigins) ? corsOrigins : corsOrigins.split(","))
    .map(origin => origin.trim()).filter(Boolean));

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

  for (const row of db.prepare("SELECT id, name, state_json FROM junctions").all()) loadJunction(row);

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
    if (["event_id", "junction_id", "vehicle_id"].some(key => typeof event[key] !== "string" || !event[key].trim())) {
      return "event_id, junction_id, and vehicle_id must be non-empty strings";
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
    if (origin && allowedOrigins.has(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("access-control-allow-methods", "GET, POST, OPTIONS");
      reply.header("access-control-allow-headers", "Content-Type, Authorization");
      reply.header("vary", "Origin");
    }
    if (request.method === "OPTIONS") {
      return reply.code(204).send();
    }
    if (request.url.startsWith("/api/") && apiToken) {
      const authorization = request.headers.authorization || "";
      const suppliedToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
      const supplied = Buffer.from(suppliedToken);
      const expected = Buffer.from(apiToken);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return reply.code(401).send({
          error: "Unauthorized",
          message: "A valid service token is required",
          statusCode: 401
        });
      }
    }
  });

  app.setErrorHandler((error, request, reply) => {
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
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async () => {
    db.prepare("SELECT 1").get();
    return { status: "ready" };
  });

  app.get("/api/junctions", async () => ({
    junctions: [...junctions.values()].map(({ id, name, mode, controller_status }) =>
      ({ id, name, mode, controller_status }))
  }));

  app.post("/api/junctions", async (request, reply) => {
    const { id, name } = request.body || {};
    if (typeof id !== "string" || !id.trim() || id.trim().length > 64
      || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id.trim())
      || typeof name !== "string" || !name.trim() || name.trim().length > 120) {
      reply.code(400);
      return { error: "ValidationError", message: "id and name must be valid strings (id: 64 chars, name: 120 chars max)", statusCode: 400 };
    }
    if (junctions.has(id.trim())) {
      reply.code(409);
      return { error: "Conflict", message: "Junction already exists", statusCode: 409 };
    }
    const junction = JunctionDomain.create({ id: id.trim(), name: name.trim() });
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

  app.get("/api/junctions/:id/state", async request => getJunction(request.params.id));

  app.post("/api/telemetry/events", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } }
  }, async (request, reply) => {
    const event = request.body;
    const validationError = validateTelemetry(event);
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

  app.post("/api/junctions/:id/commands", async (request, reply) => {
    const junction = getJunction(request.params.id);
    const command = request.body;
    if (!["MANUAL_GREEN_REQUEST", "RETURN_TO_AUTOMATIC"].includes(command?.type)) {
      reply.code(400);
      return { error: "ValidationError", message: "Unsupported command", statusCode: 400 };
    }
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

  app.post("/api/controller/ack", async (request, reply) => {
    const { junction_id, status, command_id } = request.body || {};
    if (!junction_id || !CONTROLLER_STATUSES.includes(status) || typeof command_id !== "string") {
      reply.code(400);
      return { error: "ValidationError", message: "junction_id, command_id and valid status are required", statusCode: 400 };
    }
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

  app.get("/api/junctions/:id/history", async request => {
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

  const workerErrors = new Set();
  const worker = setInterval(() => {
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
  }, 250).unref();

  app.addHook("onClose", async () => {
    clearInterval(worker);
    db.close();
  });
  return app;
}

module.exports = { createApp };
