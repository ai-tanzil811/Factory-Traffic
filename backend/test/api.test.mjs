import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import appModule from "../src/app.js";
const { createApp } = appModule;

describe("Factory interlock API", () => {
  let app;
  let dbFile;

  beforeEach(async () => {
    dbFile = path.join(os.tmpdir(), `factory-interlock-${process.pid}-${Date.now()}.db`);
    app = createApp({ filename: dbFile });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    for (const suffix of ["", "-shm", "-wal"]) {
      if (fs.existsSync(dbFile + suffix)) fs.unlinkSync(dbFile + suffix);
    }
  });

  it("creates Junction B and exposes independent state", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/junctions",
      payload: { id: "B", name: "Junction B" }
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().id).toBe("B");
  });

  it("deduplicates telemetry event IDs", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    const payload = {
      event_id: "arrival-1",
      event_type: "VEHICLE_ARRIVED",
      junction_id: "A",
      vehicle_id: "truck-1",
      vehicle_type: "TRUCK",
      sequence_no: 1,
      timestamp: new Date().toISOString(),
      direction: "NORTH"
    };
    const first = await app.inject({ method: "POST", url: "/api/telemetry/events", payload });
    const second = await app.inject({ method: "POST", url: "/api/telemetry/events", payload });
    expect(first.statusCode).toBe(200);
    expect(first.json().status).toBe("accepted");
    expect(second.json().status).toBe("duplicate");
  });

  it("rejects stale out-of-order telemetry", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    const base = {
      event_type: "VEHICLE_ARRIVED",
      junction_id: "A",
      vehicle_id: "v",
      vehicle_type: "TRUCK",
      timestamp: new Date().toISOString(),
      direction: "EAST"
    };
    await app.inject({ method: "POST", url: "/api/telemetry/events", payload: { ...base, event_id: "e-5", sequence_no: 5 } });
    const stale = await app.inject({ method: "POST", url: "/api/telemetry/events", payload: { ...base, event_id: "e-4", sequence_no: 4 } });
    expect(stale.json().status).toBe("stale");
  });

  it("returns controller NACK as degraded and supports audit filters", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    const command = await app.inject({
      method: "POST",
      url: "/api/junctions/A/commands",
      payload: { type: "MANUAL_GREEN_REQUEST", direction: "EAST" }
    });
    const commandId = command.json().state.pending_controller_command.command_id;
    const delayed = await app.inject({
      method: "POST",
      url: "/api/controller/ack",
      payload: { junction_id: "A", status: "DELAYED_ACK", command_id: commandId }
    });
    expect(delayed.json().status).toBe("pending");
    expect(delayed.json().state.actual_state).toEqual({ NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" });

    const stale = await app.inject({
      method: "POST",
      url: "/api/controller/ack",
      payload: { junction_id: "A", status: "ACK", command_id: "old-command" }
    });
    expect(stale.statusCode).toBe(409);

    const response = await app.inject({
      method: "POST",
      url: "/api/controller/ack",
      payload: {
        junction_id: "A",
        status: "NACK",
        command_id: commandId
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().state.mode).toBe("DEGRADED");

    const history = await app.inject({
      method: "GET",
      url: "/api/junctions/A/history?event_type=CONTROLLER_RESPONSE"
    });
    expect(history.statusCode).toBe(200);
    expect(history.json().history.length).toBeGreaterThan(0);
  });

  it("allows the configured frontend origin and handles preflight", async () => {
    const response = await app.inject({
      method: "OPTIONS",
      url: "/api/junctions",
      headers: { origin: "http://localhost:8443", "access-control-request-method": "POST" }
    });
    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe("http://localhost:8443");
  });

  it("supports wildcard and comma-separated CORS origins", async () => {
    await app.close();
    app = createApp({ filename: dbFile, corsOrigins: "*" });
    await app.ready();

    const wildcard = await app.inject({
      method: "OPTIONS",
      url: "/api/junctions",
      headers: { origin: "https://any.example.com" }
    });
    expect(wildcard.statusCode).toBe(204);
    expect(wildcard.headers["access-control-allow-origin"]).toBe("*");

    await app.close();
    app = createApp({
      filename: dbFile,
      corsOrigins: "https://first.example.com, https://second.example.com"
    });
    await app.ready();
    const configured = await app.inject({
      method: "OPTIONS",
      url: "/api/junctions",
      headers: { origin: "https://second.example.com" }
    });
    expect(configured.headers["access-control-allow-origin"]).toBe("https://second.example.com");
  });

  it("reports database and worker readiness and protects API routes with the service token", async () => {
    const readiness = await app.inject({ method: "GET", url: "/health/ready" });
    expect(readiness.statusCode).toBe(200);
    expect(readiness.json()).toMatchObject({ status: "ready", db: "ok", worker: "ok" });

    await app.close();
    app = createApp({ filename: dbFile, apiToken: "a".repeat(40) });
    await app.ready();

    const unauthorized = await app.inject({ method: "GET", url: "/api/junctions" });
    expect(unauthorized.statusCode).toBe(401);
    expect(unauthorized.headers["cache-control"]).toContain("no-store");
    const authorized = await app.inject({
      method: "GET",
      url: "/api/junctions",
      headers: { authorization: `Bearer ${"a".repeat(40)}` }
    });
    expect(authorized.statusCode).toBe(200);
  });

  it("downloads a consistent SQLite backup, rejects corrupt restores, and restores valid backups", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    const backupResponse = await app.inject({ method: "GET", url: "/api/system/backup" });
    expect(backupResponse.statusCode).toBe(200);
    expect(backupResponse.headers["content-type"]).toBe("application/octet-stream");
    expect(backupResponse.rawPayload.subarray(0, 15).toString("ascii")).toBe("SQLite format 3");

    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "B", name: "Junction B" } });
    let list = await app.inject({ method: "GET", url: "/api/junctions" });
    expect(list.json().junctions).toHaveLength(2);

    const invalidRestore = await app.inject({
      method: "POST",
      url: "/api/system/restore",
      payload: { filename: "bad.db", data_base64: Buffer.from("corrupt data ".repeat(20)).toString("base64") }
    });
    expect(invalidRestore.statusCode).toBe(400);

    const validRestore = await app.inject({
      method: "POST",
      url: "/api/system/restore",
      payload: { filename: "snapshot.db", data_base64: backupResponse.rawPayload.toString("base64") }
    });
    expect(validRestore.statusCode).toBe(200);
    expect(validRestore.json()).toMatchObject({ status: "restored", junctions_count: 1 });

    list = await app.inject({ method: "GET", url: "/api/junctions" });
    expect(list.json().junctions).toHaveLength(1);
    expect(list.json().junctions[0].id).toBe("A");
  });

  it("rejects unexpected properties via strict schema validation", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/junctions",
      payload: { id: "C", name: "Junction C", unexpected: true }
    });
    expect(response.statusCode).toBe(400);
  });

  it("recovers a junction interrupted during a transition into fail-safe", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    await app.inject({
      method: "POST",
      url: "/api/junctions/A/commands",
      payload: { type: "MANUAL_GREEN_REQUEST", direction: "EAST" }
    });

    await app.close();
    app = createApp({ filename: dbFile });
    await app.ready();

    const state = await app.inject({ method: "GET", url: "/api/junctions/A/state" });
    expect(state.json().mode).toBe("FAIL_SAFE");
    expect(state.json().desired_state).toEqual({ NORTH: "RED", SOUTH: "RED", EAST: "RED", WEST: "RED" });
    expect(state.json().pending_controller_command).not.toBeNull();
    const history = await app.inject({ method: "GET", url: "/api/junctions/A/history?event_type=CRASH_RECOVERY" });
    expect(history.json().history).toHaveLength(1);
  });

  it("keeps all events in a concurrent telemetry burst", async () => {
    await app.inject({ method: "POST", url: "/api/junctions", payload: { id: "A", name: "Junction A" } });
    const events = Array.from({ length: 20 }, (_, index) => ({
      event_id: `burst-${index}`,
      event_type: "VEHICLE_ARRIVED",
      junction_id: "A",
      vehicle_id: `vehicle-${index}`,
      vehicle_type: "TRUCK",
      sequence_no: 1,
      timestamp: new Date().toISOString(),
      direction: ["NORTH", "SOUTH", "EAST", "WEST"][index % 4]
    }));
    const responses = await Promise.all(events.map(payload =>
      app.inject({ method: "POST", url: "/api/telemetry/events", payload })));
    expect(responses.every(response => response.statusCode === 200)).toBe(true);
    const state = await app.inject({ method: "GET", url: "/api/junctions/A/state" });
    const queueTotal = Object.values(state.json().queues).reduce((sum, queue) => sum + queue.length, 0);
    expect(queueTotal).toBe(20);
  });
});
