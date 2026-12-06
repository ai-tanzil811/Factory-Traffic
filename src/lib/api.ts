export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export const VEHICLES = ["EMPLOYEE_VEHICLE", "FORKLIFT", "TRUCK", "EMERGENCY"] as const;
export const SIGNALS = ["RED", "YELLOW", "GREEN"] as const;

export type Direction = (typeof DIRECTIONS)[number];
export type VehicleType = (typeof VEHICLES)[number];
export type Signal = (typeof SIGNALS)[number];

export type QueueItem = {
  vehicle_id: string;
  vehicle_type: VehicleType;
  priority: number;
  enqueued_at: number;
};

export type JunctionState = {
  id: string;
  name: string;
  mode: string;
  controller_status: string;
  transition_phase: string;
  phase_ends_at: number | null;
  active_axis: string | null;
  pending_axis: "NORTH_SOUTH" | "EAST_WEST" | null;
  desired_state: Record<Direction, Signal>;
  actual_state: Record<Direction, Signal>;
  queues: Record<Direction, QueueItem[]>;
  pending_controller_command: {
    command_id: string;
    desired_state: Record<Direction, Signal>;
    issued_at: number;
    timeout_at: number;
  } | null;
};

export type JunctionSummary = Pick<JunctionState, "id" | "name" | "mode" | "controller_status">;

export type AuditRecord = {
  id: number;
  timestamp: number;
  event_type: string;
  direction: Direction | null;
  mode: string | null;
  from_state: string | null;
  to_state: string | null;
  desired_state: Record<Direction, Signal> | null;
  actual_state: Record<Direction, Signal> | null;
  reason: string | null;
  payload: unknown;
};

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const apiBase = (import.meta.env.VITE_API_BASE_URL || "/api").replace(/\/+$/, "");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
  } catch {
    throw new ApiError("The API is unreachable. Check service status and deployment configuration.", 0);
  }

  const body = await response.text();
  let payload: { message?: unknown; error?: unknown } = {};
  if (body) {
    try {
      payload = JSON.parse(body) as typeof payload;
    } catch {
      if (response.ok) throw new ApiError("The API returned an invalid response.", response.status);
    }
  }
  if (!response.ok) {
    const message = typeof payload.message === "string"
      ? payload.message
      : response.status === 401
        ? "Access is required to use the operator console."
        : `Request failed with status ${response.status}.`;
    throw new ApiError(message, response.status);
  }
  if (!body) return undefined as T;
  return payload as T;
}

function jsonBody(value: unknown): Pick<RequestInit, "method" | "body"> {
  return { method: "POST", body: JSON.stringify(value) };
}

export const api = {
  health: () => request<{ status: string }>("/health/ready"),
  listJunctions: () => request<{ junctions: JunctionSummary[] }>("/junctions"),
  getState: (id: string) => request<JunctionState>(`/junctions/${encodeURIComponent(id)}/state`),
  getHistory: (id: string, filters: { event_type?: string; direction?: string; mode?: string } = {}) => {
    const query = new URLSearchParams({ limit: "100" });
    for (const [key, value] of Object.entries(filters)) {
      if (value) query.set(key, value);
    }
    return request<{ history: AuditRecord[] }>(
      `/junctions/${encodeURIComponent(id)}/history?${query.toString()}`,
    );
  },
  createJunction: (id: string, name: string) =>
    request<JunctionState>("/junctions", jsonBody({ id, name })),
  submitTelemetry: (event: {
    event_type: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED";
    junction_id: string;
    vehicle_id: string;
    vehicle_type: VehicleType;
    sequence_no: number;
    timestamp: string;
    direction: Direction;
  }) => request("/telemetry/events", jsonBody({ event_id: crypto.randomUUID(), ...event })),
  command: (id: string, command: { type: "MANUAL_GREEN_REQUEST"; direction: Direction } | { type: "RETURN_TO_AUTOMATIC" }) =>
    request(`/junctions/${encodeURIComponent(id)}/commands`, jsonBody(command)),
  controllerResponse: (id: string, commandId: string, status: "ACK" | "NACK" | "OFFLINE" | "DELAYED_ACK") =>
    request("/controller/ack", jsonBody({ junction_id: id, command_id: commandId, status })),
};
