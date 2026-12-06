import { describe, it, expect } from "vitest";
import domain from "../src/domain.js";
const { JunctionDomain, redAll, ensureSafeJunction } = domain;

describe("junction domain safety", () => {
  it("never permits conflicting greens", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    junction.desired_state = redAll();
    junction.desired_state.NORTH = "GREEN";
    junction.desired_state.SOUTH = "GREEN";
    junction.desired_state.EAST = "GREEN";
    expect(() => ensureSafeJunction(junction)).toThrow("Conflicting greens");
  });

  it("keeps a clear event from reducing an empty queue below zero", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.clearVehicle({
      event_id: "clear-1",
      direction: "EAST",
      vehicle_id: "missing",
      sequence_no: 1,
      timestamp: new Date().toISOString()
    });
    expect(junction.queues.EAST).toHaveLength(0);
  });

  it("runs manual green through yellow and all red", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");
    expect(junction.mode).toBe("MANUAL");
    expect(junction.transition_phase).toBe("YELLOW");
    expect(junction.phase_ends_at).toBeGreaterThan(Date.now());

    domain.advanceTransition(Date.now() + 5001);
    expect(junction.transition_phase).toBe("ALL_RED");
    domain.advanceTransition(Date.now() + 8000);
    expect(junction.transition_phase).toBe("GREEN");
    expect(junction.desired_state.EAST).toBe("GREEN");
    expect(junction.desired_state.WEST).toBe("GREEN");
  });

  it("allows emergency preemption and controller failures enter degraded states", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");
    domain.requestEmergency("NORTH");
    expect(junction.mode).toBe("EMERGENCY");
    domain.controllerResponse("OFFLINE");
    expect(junction.mode).toBe("FAIL_SAFE");
  });
});
