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
    const response = await app.inject({
      method: "POST",
      url: "/api/controller/ack",
      payload: { junction_id: "A", status: "NACK", command_id: "cmd-1" }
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
});
