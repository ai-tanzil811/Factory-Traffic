const { randomUUID } = require("node:crypto");

const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"];
const VEHICLE_PRIORITY = { EMERGENCY: 1000, TRUCK: 100, FORKLIFT: 50, EMPLOYEE_VEHICLE: 10 };

function redAll() {
  return Object.fromEntries(DIRECTIONS.map(direction => [direction, "RED"]));
}

function greenAxis(axis) {
  const desired = redAll();
  if (axis === "NORTH_SOUTH") {
    desired.NORTH = "GREEN";
    desired.SOUTH = "GREEN";
  } else if (axis === "EAST_WEST") {
    desired.EAST = "GREEN";
    desired.WEST = "GREEN";
  }
  return desired;
}

function yellowAxis(axis) {
  const desired = redAll();
  if (axis === "NORTH_SOUTH") {
    desired.NORTH = "YELLOW";
    desired.SOUTH = "YELLOW";
  } else if (axis === "EAST_WEST") {
    desired.EAST = "YELLOW";
    desired.WEST = "YELLOW";
  }
  return desired;
}

function axisForDirection(direction) {
  return direction === "NORTH" || direction === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST";
}

function ensureSafeJunction(junction) {
  const northSouthGreen = junction.desired_state.NORTH === "GREEN" || junction.desired_state.SOUTH === "GREEN";
  const eastWestGreen = junction.desired_state.EAST === "GREEN" || junction.desired_state.WEST === "GREEN";
  if (northSouthGreen && eastWestGreen) throw new Error("Conflicting greens are forbidden");
}

function scoreQueue(queue, now = Date.now()) {
  if (!queue.length) return 0;
  const oldest = Math.min(...queue.map(item => item.enqueued_at));
  const waitSeconds = Math.max(0, (now - oldest) / 1000);
  const priority = Math.max(...queue.map(item => item.priority));
  return 10 * queue.length + priority + waitSeconds + Math.max(0, waitSeconds - 60) * 20;
}

function selectScheduledAxis(junction, now = Date.now()) {
  const northSouth = scoreQueue([...junction.queues.NORTH, ...junction.queues.SOUTH], now);
  const eastWest = scoreQueue([...junction.queues.EAST, ...junction.queues.WEST], now);
  if (northSouth === 0 && eastWest === 0) return null;
  return northSouth >= eastWest ? "NORTH_SOUTH" : "EAST_WEST";
}

class JunctionDomain {
  constructor(junction) {
    this.junction = junction;
  }

  static create({ id, name }) {
    return {
      id, name, mode: "AUTOMATIC", controller_status: "ONLINE",
      desired_state: redAll(), actual_state: redAll(),
      transition_phase: "ALL_RED", phase_ends_at: null,
      active_axis: null, pending_axis: "NORTH_SOUTH",
      pending_controller_command: null,
      manual_direction: null, manual_expires_at: null, emergency_active: false,
      version: 1,
      queues: { NORTH: [], SOUTH: [], EAST: [], WEST: [] },
      processed_sequence: {},
      updated_at: Date.now()
    };
  }

  _checkEvent(event) {
    const previous = this.junction.processed_sequence[event.direction] ?? 0;
    if (event.sequence_no < previous) return { status: "stale", previous_sequence: previous };
    this.junction.processed_sequence[event.direction] = event.sequence_no;
    return null;
  }

  addArrival(event) {
    const checked = this._checkEvent(event);
    if (checked) return checked;
    this.junction.queues[event.direction].push({
      vehicle_id: event.vehicle_id,
      priority: VEHICLE_PRIORITY[event.vehicle_type],
      vehicle_type: event.vehicle_type,
      enqueued_at: Date.parse(event.timestamp)
    });
    if (event.vehicle_type === "EMERGENCY") this.requestEmergency(event.direction);
    else if (this.junction.mode === "AUTOMATIC") this.schedule();
    return { status: "accepted" };
  }

  clearVehicle(event) {
    const checked = this._checkEvent(event);
    if (checked) return checked;
    const queue = this.junction.queues[event.direction];
    const index = queue.findIndex(item => item.vehicle_id === event.vehicle_id);
    if (index >= 0) queue.splice(index, 1);
    const emergencyRemains = DIRECTIONS.some(direction =>
      this.junction.queues[direction].some(item => item.vehicle_type === "EMERGENCY"));
    if (this.junction.mode === "EMERGENCY" && !emergencyRemains) {
      this.junction.emergency_active = false;
      this.junction.mode = "AUTOMATIC";
      this.schedule();
    } else if (this.junction.mode === "AUTOMATIC") this.schedule();
    return { status: "accepted" };
  }

  schedule(now = Date.now()) {
    const junction = this.junction;
    if (junction.mode !== "AUTOMATIC" || junction.transition_phase !== "GREEN"
      || (junction.phase_ends_at && now < junction.phase_ends_at)
      || junction.pending_controller_command) return;
    const axis = selectScheduledAxis(junction, now);
    if (axis && axis !== junction.active_axis) this.transitionTo(axis);
  }

  _issueControllerCommand(targetState) {
    const now = Date.now();
    const command = {
      command_id: randomUUID(),
      desired_state: { ...targetState },
      issued_at: now,
      timeout_at: now + 30000
    };
    this.junction.desired_state = { ...targetState };
    this.junction.pending_controller_command = command;
    return command;
  }

  transitionTo(axis) {
    if (!["NORTH_SOUTH", "EAST_WEST"].includes(axis)) throw new Error("Invalid traffic axis");
    if (axis === this.junction.active_axis && this.junction.transition_phase === "GREEN") return;
    this.junction.pending_axis = axis;
    this.junction.phase_ends_at = null;
    this.junction.transition_phase = "YELLOW";
    this._issueControllerCommand(yellowAxis(this.junction.active_axis));
  }

  advanceTransition(now = Date.now()) {
    const junction = this.junction;
    if (junction.mode === "FAIL_SAFE" || junction.pending_controller_command
      || !junction.phase_ends_at || now < junction.phase_ends_at) return false;
    if (junction.transition_phase === "YELLOW") {
      junction.transition_phase = "ALL_RED";
      junction.phase_ends_at = null;
      this._issueControllerCommand(redAll());
      return true;
    }
    if (junction.transition_phase === "ALL_RED" && junction.pending_axis) {
      this._issueControllerCommand(greenAxis(junction.pending_axis));
      return true;
    }
    return false;
  }

  manualGreen(direction) {
    const junction = this.junction;
    if (junction.mode === "EMERGENCY" || junction.mode === "FAIL_SAFE" || junction.mode === "DEGRADED") {
      const error = new Error("Current safety mode prevents a manual override");
      error.statusCode = 409;
      throw error;
    }
    const axis = axisForDirection(direction);
    junction.mode = "MANUAL";
    junction.manual_direction = axis;
    junction.manual_expires_at = Date.now() + 60000;
    this.transitionTo(axis);
  }

  returnToAutomatic() {
    const recovering = this.junction.mode === "FAIL_SAFE" || this.junction.mode === "DEGRADED";
    if (recovering) {
      const allRed = DIRECTIONS.every(direction => this.junction.actual_state[direction] === "RED");
      if (!allRed || this.junction.controller_status !== "ONLINE"
        || this.junction.pending_controller_command) {
        const error = new Error("Acknowledge the all-red controller command before resuming automatic mode");
        error.statusCode = 409;
        throw error;
      }
    }
    this.junction.mode = "AUTOMATIC";
    this.junction.manual_direction = null;
    this.junction.manual_expires_at = null;
    if (recovering && this.junction.transition_phase === "ALL_RED") {
      this.junction.pending_axis = this.junction.active_axis || "NORTH_SOUTH";
      if (!this.junction.phase_ends_at) this.junction.phase_ends_at = Date.now() + 2000;
    }
    this.schedule();
  }

  requestEmergency(direction) {
    const junction = this.junction;
    junction.mode = "EMERGENCY";
    junction.emergency_active = true;
    junction.manual_direction = null;
    junction.manual_expires_at = null;
    this.transitionTo(axisForDirection(direction));
  }

  controllerResponse(status, commandId) {
    const junction = this.junction;
    const command = junction.pending_controller_command;
    if (!command || command.command_id !== commandId) {
      return { status: "stale", message: "No matching pending controller command" };
    }
    if (status === "DELAYED_ACK") return { status: "pending", command_id: command.command_id };
    if (status === "ACK") {
      junction.actual_state = { ...command.desired_state };
      junction.pending_controller_command = null;
      junction.controller_status = "ONLINE";
      if (junction.transition_phase === "YELLOW") {
        junction.phase_ends_at = Date.now() + 5000;
      } else if (junction.transition_phase === "ALL_RED"
        && command.desired_state.NORTH === "RED" && command.desired_state.EAST === "RED") {
        junction.phase_ends_at = Date.now() + 2000;
      } else if (junction.transition_phase === "ALL_RED") {
        junction.active_axis = junction.pending_axis;
        junction.pending_axis = null;
        junction.transition_phase = "GREEN";
        junction.phase_ends_at = null;
        if (junction.mode === "AUTOMATIC") this.schedule();
      }
      return { status: "acknowledged", command_id: command.command_id };
    }
    junction.controller_status = "DEGRADED";
    junction.mode = status === "OFFLINE" ? "FAIL_SAFE" : "DEGRADED";
    const failSafeState = redAll();
    junction.desired_state = failSafeState;
    junction.transition_phase = "ALL_RED";
    junction.pending_axis = null;
    junction.phase_ends_at = null;
    const now = Date.now();
    junction.pending_controller_command = {
      command_id: randomUUID(),
      desired_state: { ...failSafeState },
      issued_at: now,
      timeout_at: now + 30000
    };
    junction.phase_ends_at = null;
    junction.pending_controller_command = null;
    return { status: "failed", mode: junction.mode };
  }
}

module.exports = {
  DIRECTIONS, VEHICLE_PRIORITY, greenAxis, redAll, ensureSafeJunction,
  scoreQueue, selectScheduledAxis, JunctionDomain
};
