const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"];
const VEHICLE_PRIORITY = {
  EMERGENCY: 1000,
  TRUCK: 100,
  FORKLIFT: 50,
  EMPLOYEE_VEHICLE: 10
};

function redAll() {
  return Object.fromEntries(DIRECTIONS.map(direction => [direction, "RED"]));
}

function greenAxis(axis) {
  const desired = redAll();
  if (axis === "NORTH_SOUTH") {
    desired.NORTH = "GREEN";
    desired.SOUTH = "GREEN";
  } else {
    desired.EAST = "GREEN";
    desired.WEST = "GREEN";
  }
  return desired;
}

function ensureSafeJunction(junction) {
  if (junction.desired_state.NORTH === "GREEN" && junction.desired_state.SOUTH === "GREEN"
    && (junction.desired_state.EAST === "GREEN" || junction.desired_state.WEST === "GREEN")) {
    throw new Error("Conflicting greens are forbidden");
  }
  if (junction.desired_state.EAST === "GREEN" && junction.desired_state.WEST === "GREEN"
    && (junction.desired_state.NORTH === "GREEN" || junction.desired_state.SOUTH === "GREEN")) {
    throw new Error("Conflicting greens are forbidden");
  }
}

class JunctionDomain {
  constructor(junction) {
    this.junction = junction;
  }

  static create({ id, name }) {
    const now = Date.now();
    return {
      id,
      name,
      mode: "AUTOMATIC",
      controller_status: "ONLINE",
      desired_state: greenAxis("NORTH_SOUTH"),
      actual_state: greenAxis("NORTH_SOUTH"),
      transition_phase: "GREEN",
      phase_ends_at: null,
      active_axis: "NORTH_SOUTH",
      manual_direction: null,
      manual_expires_at: null,
      emergency_active: false,
      version: 1,
      queues: { NORTH: [], SOUTH: [], EAST: [], WEST: [] },
      processed_sequence: {},
      updated_at: now
    };
  }

  addArrival(event) {
    const processed = this._checkEvent(event);
    if (processed) return processed;

    const queue = this.junction.queues[event.direction];
    queue.push({
      vehicle_id: event.vehicle_id,
      priority: VEHICLE_PRIORITY[event.vehicle_type] ?? 0,
      vehicle_type: event.vehicle_type,
      enqueued_at: Date.parse(event.timestamp)
    });
    if (event.vehicle_type === "EMERGENCY") {
      this.requestEmergency(event.direction);
    }
  }

  clearVehicle(event) {
    const processed = this._checkEvent(event);
    if (processed) return processed;
    const queue = this.junction.queues[event.direction];
    const index = queue.findIndex(item => item.vehicle_id === event.vehicle_id);
    if (index >= 0) queue.splice(index, 1);
  }

  _checkEvent(event) {
    const previous = this.junction.processed_sequence[event.direction] ?? 0;
    if (event.sequence_no < previous) {
      return { status: "stale", previous_sequence: previous };
    }
    this.junction.processed_sequence[event.direction] = event.sequence_no;
    return null;
  }

  transitionTo(axis) {
    const currentAxis = this.junction.active_axis;
    if (axis === currentAxis) return;
    this.junction.mode = this.junction.mode === "EMERGENCY" ? "EMERGENCY" : this.junction.mode;
    this.junction.transition_phase = "YELLOW";
    this.junction.phase_ends_at = Date.now() + 5000;
    this.junction.pending_axis = axis;
  }

  advanceTransition(now = Date.now()) {
    if (!this.junction.phase_ends_at || now < this.junction.phase_ends_at) return false;
    if (this.junction.transition_phase === "YELLOW") {
      this.junction.transition_phase = "ALL_RED";
      this.junction.desired_state = redAll();
      this.junction.phase_ends_at = now + 2000;
      return true;
    }
    if (this.junction.transition_phase === "ALL_RED") {
      const axis = this.junction.pending_axis || this.junction.manual_direction
        || this.junction.active_axis;
      this.junction.desired_state = greenAxis(axis);
      ensureSafeJunction(this.junction);
      this.junction.actual_state = { ...this.junction.desired_state };
      this.junction.active_axis = axis;
      this.junction.transition_phase = "GREEN";
      this.junction.phase_ends_at = null;
      this.junction.pending_axis = null;
      return true;
    }
    return false;
  }

  manualGreen(direction) {
    const axis = direction === "NORTH" || direction === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST";
    if (this.junction.mode === "EMERGENCY") {
      const error = new Error("Emergency preemption is active");
      error.statusCode = 409;
      throw error;
    }
    this.junction.mode = "MANUAL";
    this.junction.manual_direction = axis;
    this.junction.manual_expires_at = Date.now() + 60000;
    this.transitionTo(axis);
  }

  returnToAutomatic() {
    this.junction.mode = "AUTOMATIC";
    this.junction.manual_direction = null;
    this.junction.manual_expires_at = null;
  }

  requestEmergency(direction) {
    const axis = direction === "NORTH" || direction === "SOUTH" ? "NORTH_SOUTH" : "EAST_WEST";
    this.junction.mode = "EMERGENCY";
    this.junction.emergency_active = true;
    this.junction.manual_direction = null;
    this.junction.manual_expires_at = null;
    this.transitionTo(axis);
  }

  controllerResponse(status) {
    if (status === "ACK") {
      this.junction.actual_state = { ...this.junction.desired_state };
      this.junction.controller_status = "ONLINE";
      return;
    }
    if (status === "DELAYED_ACK") return;
    this.junction.controller_status = "DEGRADED";
    this.junction.mode = status === "OFFLINE" ? "FAIL_SAFE" : "DEGRADED";
  }
}

module.exports = {
  DIRECTIONS,
  greenAxis,
  redAll,
  ensureSafeJunction,
  JunctionDomain
};
