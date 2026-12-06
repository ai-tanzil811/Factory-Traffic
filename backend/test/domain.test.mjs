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

  it("requires controller ACKs through yellow, all red, and green", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    junction.transition_phase = "GREEN";
    junction.active_axis = "NORTH_SOUTH";
    junction.desired_state.NORTH = "GREEN";
    junction.desired_state.SOUTH = "GREEN";
    junction.actual_state.NORTH = "GREEN";
    junction.actual_state.SOUTH = "GREEN";
    const domain = new JunctionDomain(junction);
    const initialActual = { ...junction.actual_state };
    domain.manualGreen("EAST");
    expect(junction.mode).toBe("MANUAL");
    expect(junction.transition_phase).toBe("YELLOW");
    expect(junction.actual_state).toEqual(initialActual);

    let command = junction.pending_controller_command;
    const yellowState = { ...command.desired_state };
    domain.controllerResponse("ACK", command.command_id);
    expect(junction.actual_state).toEqual(yellowState);
    domain.advanceTransition(Date.now() + 5001);
    expect(junction.transition_phase).toBe("ALL_RED");
    command = junction.pending_controller_command;
    domain.controllerResponse("ACK", command.command_id);
    expect(junction.actual_state).toEqual(redAll());
    domain.advanceTransition(Date.now() + 8000);
    command = junction.pending_controller_command;
    domain.controllerResponse("ACK", command.command_id);
    expect(junction.transition_phase).toBe("GREEN");
    expect(junction.actual_state.EAST).toBe("GREEN");
    expect(junction.actual_state.WEST).toBe("GREEN");
    expect(junction.desired_state.EAST).toBe("GREEN");
    expect(junction.desired_state.WEST).toBe("GREEN");
  });

  it("keeps a fail-safe command pending after a controller rejection", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    junction.transition_phase = "GREEN";
    junction.active_axis = "NORTH_SOUTH";
    junction.desired_state.NORTH = "GREEN";
    junction.desired_state.SOUTH = "GREEN";
    junction.actual_state.NORTH = "GREEN";
    junction.actual_state.SOUTH = "GREEN";
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");

    const rejectedCommand = junction.pending_controller_command.command_id;
    expect(domain.controllerResponse("NACK", rejectedCommand).mode).toBe("DEGRADED");
    const failSafeCommand = junction.pending_controller_command;
    expect(failSafeCommand).not.toBeNull();
    expect(failSafeCommand.command_id).not.toBe(rejectedCommand);
    expect(failSafeCommand.desired_state).toEqual(redAll());
    expect(junction.actual_state.NORTH).toBe("GREEN");

    domain.controllerResponse("ACK", failSafeCommand.command_id);
    expect(junction.actual_state).toEqual(redAll());
    expect(junction.pending_controller_command).toBeNull();
    expect(junction.mode).toBe("DEGRADED");
    expect(() => domain.returnToAutomatic()).not.toThrow();
    expect(junction.mode).toBe("AUTOMATIC");
  });

  it("does not overwrite an in-flight command during emergency preemption", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");
    const commandId = junction.pending_controller_command.command_id;

    domain.requestEmergency("NORTH");

    expect(junction.pending_controller_command.command_id).toBe(commandId);
    expect(junction.pending_axis).toBe("NORTH_SOUTH");
    expect(junction.mode).toBe("EMERGENCY");
  });

  it("ignores stale controller acknowledgements", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");
    const before = { ...junction.actual_state };
    expect(domain.controllerResponse("ACK", "not-current").status).toBe("stale");
    expect(junction.actual_state).toEqual(before);
  });

  it("only resumes automatic mode after an all-red fail-safe acknowledgement", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    junction.mode = "FAIL_SAFE";
    junction.actual_state = { ...redAll() };
    junction.controller_status = "ONLINE";
    expect(() => domain.returnToAutomatic()).not.toThrow();
    expect(junction.mode).toBe("AUTOMATIC");
    expect(junction.pending_axis).toBe("NORTH_SOUTH");
    expect(junction.phase_ends_at).toBeGreaterThan(Date.now());
  });

  it("allows emergency preemption and controller failures enter degraded states", () => {
    const junction = JunctionDomain.create({ id: "A", name: "Junction A" });
    const domain = new JunctionDomain(junction);
    domain.manualGreen("EAST");
    domain.requestEmergency("NORTH");
    expect(junction.mode).toBe("EMERGENCY");
    domain.controllerResponse("OFFLINE", junction.pending_controller_command.command_id);
    expect(junction.mode).toBe("FAIL_SAFE");
  });
});
