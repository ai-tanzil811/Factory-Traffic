const Fastify = require("fastify");
const { JunctionDomain, DIRECTIONS } = require("./domain");
const { openDatabase } = require("./database");

function createApp({ filename = undefined, logger = false } = {}) {
  const app = Fastify({ logger });
  const db = openDatabase(filename);
  const junctions = new Map();

  function persist(junction) {
    junction.version += 1;
    db.prepare(`
      INSERT INTO junctions (id, name, state_json, version, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name=excluded.name, state_json=excluded.state_json,
        version=excluded.version, updated_at=excluded.updated_at
    `).run(junction.id, junction.name, JSON.stringify(junction), junction.version, Date.now());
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

  function loadJunction(row) {
    const state = JSON.parse(row.state_json);
    if (state.transition_phase && state.transition_phase !== "GREEN") {
      state.transition_phase = "ALL_RED";
      state.phase_ends_at = null;
      state.pending_axis = null;
      state.mode = "FAIL_SAFE";
      state.controller_status = "DEGRADED";
      state.desired_state = { NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" };
      audit(row.id, {
        event_type: "CRASH_RECOVERY",
        mode: "FAIL_SAFE",
        desired_state: state.desired_state,
        actual_state: state.actual_state,
        reason: "Restored state was interrupted; fail-safe ALL_RED applied"
      });
    }
    junctions.set(row.id, state);
  }

  for (const row of db.prepare("SELECT id, name, state_json FROM junctions").all()) {
    loadJunction(row);
  }

  function getJunction(id) {
    const junction = junctions.get(id);
    if (!junction) {
      const error = new Error("Junction not found");
      error.statusCode = 404;
      throw error;
    }
    return junction;
  }

  app.setErrorHandler((error, request, reply) => {
    reply.status(error.statusCode || 500).send({
      error: error.statusCode ? "RequestError" : "InternalError",
      message: error.message,
      statusCode: error.statusCode || 500
    });
  });

  app.get("/health", async () => ({ status: "ok", timestamp: new Date().toISOString() }));

  app.get("/api/junctions", async () => ({
    junctions: [...junctions.values()].map(({ id, name, mode, controller_status }) =>
      ({ id, name, mode, controller_status }))
  }));

  app.post("/api/junctions", async (request, reply) => {
    const { id, name } = request.body || {};
    if (!id || !name) {
      reply.code(400);
      return { error: "ValidationError", message: "id and name are required", statusCode: 400 };
    }
    if (junctions.has(id)) {
      reply.code(409);
      return { error: "Conflict", message: "Junction already exists", statusCode: 409 };
    }
    const junction = JunctionDomain.create({ id, name });
    junctions.set(id, junction);
    persist(junction);
    audit(id, { event_type: "JUNCTION_CREATED", mode: junction.mode, reason: "Junction initialized" });
    return reply.code(201).send(junction);
  });

  app.get("/api/junctions/:id/state", async request => getJunction(request.params.id));

  app.post("/api/telemetry/events", async (request, reply) => {
    const event = request.body;
    const required = ["event_id", "junction_id", "vehicle_id", "vehicle_type", "sequence_no", "timestamp", "direction"];
    const missing = required.filter(key => event?.[key] === undefined);
    if (missing.length) {
      reply.code(400);
      return { error: "ValidationError", message: `Missing fields: ${missing.join(", ")}`, statusCode: 400 };
    }
    if (!DIRECTIONS.includes(event.direction)) {
      reply.code(400);
      return { error: "ValidationError", message: "Invalid direction", statusCode: 400 };
    }
    const junction = getJunction(event.junction_id);
    const duplicate = db.prepare(
      "SELECT status, payload_json FROM processed_events WHERE junction_id=? AND event_id=?"
    ).get(junction.id, event.event_id);
    if (duplicate) {
      return reply.code(200).send({ status: "duplicate", event_id: event.event_id });
    }

    const domain = new JunctionDomain(junction);
    const stale = domain._checkEvent(event);
    if (stale) {
      db.prepare(
        "INSERT INTO processed_events (junction_id,event_id,status,payload_json,timestamp) VALUES (?,?,?,?,?)"
      ).run(junction.id, event.event_id, "stale", JSON.stringify(event), Date.now());
      audit(junction.id, { event_type: "EVENT_STALE", direction: event.direction, mode: junction.mode,
        reason: "Out-of-order sequence number", payload: event });
      return reply.code(200).send({ status: "stale", event_id: event.event_id });
    }

    if (event.event_type === "VEHICLE_ARRIVED") domain.addArrival(event);
    else if (event.event_type === "VEHICLE_CLEARED") domain.clearVehicle(event);
    else {
      reply.code(400);
      return { error: "ValidationError", message: "Invalid event_type", statusCode: 400 };
    }

    db.prepare(
      "INSERT INTO processed_events (junction_id,event_id,status,payload_json,timestamp) VALUES (?,?,?,?,?)"
    ).run(junction.id, event.event_id, "accepted", JSON.stringify(event), Date.now());
    persist(junction);
    audit(junction.id, { event_type: event.event_type, direction: event.direction, mode: junction.mode,
      desired_state: junction.desired_state, actual_state: junction.actual_state,
      reason: "Telemetry accepted", payload: event });
    return { status: "accepted", event_id: event.event_id, state: junction };
  });

  app.post("/api/junctions/:id/commands", async (request, reply) => {
    const junction = getJunction(request.params.id);
    const command = request.body;
    if (!["MANUAL_GREEN_REQUEST", "RETURN_TO_AUTOMATIC"].includes(command?.type)) {
      reply.code(400);
      return { error: "ValidationError", message: "Unsupported command", statusCode: 400 };
    }
    const domain = new JunctionDomain(junction);
    if (command.type === "RETURN_TO_AUTOMATIC") domain.returnToAutomatic();
    else {
      if (!DIRECTIONS.includes(command.direction)) {
        reply.code(400);
        return { error: "ValidationError", message: "Invalid direction", statusCode: 400 };
      }
      domain.manualGreen(command.direction);
    }
    persist(junction);
    audit(junction.id, { event_type: "COMMAND", direction: command.direction ?? null, mode: junction.mode,
      desired_state: junction.desired_state, actual_state: junction.actual_state,
      reason: command.type, payload: command });
    return { status: "accepted", state: junction };
  });

  app.post("/api/controller/ack", async (request, reply) => {
    const { junction_id, status, command_id } = request.body || {};
    if (!junction_id || !["ACK", "NACK", "OFFLINE", "DELAYED_ACK"].includes(status)) {
      reply.code(400);
      return { error: "ValidationError", message: "junction_id and valid status are required", statusCode: 400 };
    }
    const junction = getJunction(junction_id);
    const domain = new JunctionDomain(junction);
    domain.controllerResponse(status);
    persist(junction);
    audit(junction.id, { event_type: "CONTROLLER_RESPONSE", mode: junction.mode,
      desired_state: junction.desired_state, actual_state: junction.actual_state,
      reason: status, payload: { command_id } });
    return { status: "accepted", state: junction };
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
    params.push(Number(request.query.limit) || 100);
    const rows = db.prepare(
      `SELECT * FROM audit_log WHERE ${clauses.join(" AND ")}
       ORDER BY id DESC LIMIT ?`
    ).all(...params);
    return { history: rows.map(row => ({
      ...row,
      desired_state: row.desired_state ? JSON.parse(row.desired_state) : null,
      actual_state: row.actual_state ? JSON.parse(row.actual_state) : null,
      payload: row.payload ? JSON.parse(row.payload) : null
    })) };
  });

  setInterval(() => {
    for (const junction of junctions.values()) {
      const domain = new JunctionDomain(junction);
      if (domain.advanceTransition()) {
        persist(junction);
        audit(junction.id, { event_type: "TRANSITION_COMPLETED", mode: junction.mode,
          desired_state: junction.desired_state, actual_state: junction.actual_state,
          reason: junction.transition_phase });
      }
    }
  }, 250).unref();

  app.addHook("onClose", async () => db.close());
  return app;
}

module.exports = { createApp };
