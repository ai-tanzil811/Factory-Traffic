export const DIRECTIONS = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
export const VEHICLES = ["EMPLOYEE_VEHICLE", "FORKLIFT", "TRUCK", "EMERGENCY"] as const;
export const SIGNALS = ["RED", "YELLOW", "GREEN"] as const;
export const MAX_RESTORE_BYTES = 2.5 * 1024 * 1024;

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

export type HealthStatus = {
  status: string;
  db?: string;
  worker?: string;
  junctions?: number;
};

export type RestoreResult = {
  status: string;
  junctions_count: number;
  audit_count: number;
};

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

export function isAuthError(error: unknown): error is ApiError {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

const apiBase = (import.meta.env.VITE_API_BASE_URL || "/api").replace(/\/+$/, "");
const REQUEST_TIMEOUT_MS = 12000;

function formatErrorStatus(status: number, serverMessage?: unknown): string {
  if (typeof serverMessage === "string" && serverMessage.trim()) return serverMessage;
  if (status === 401) return "Cloudflare Access session expired or missing. Reload to sign in again.";
  if (status === 403) return "Access denied for your operator identity.";
  if (status === 504) return "The API proxy timed out waiting for the backend.";
  if (status === 502 || status === 503) return "The backend API service is temporarily unavailable.";
  return `Request failed with status ${status}.`;
}

async function performFetch(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(`${apiBase}${path}`, {
      ...init,
      cache: "no-store",
      credentials: "same-origin",
      signal: init?.signal ?? AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const isTimeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    if (isTimeout) {
      throw new ApiError("Request timed out while waiting for the API proxy.", 504);
    }
    throw new ApiError("The API is unreachable. Check service status and deployment configuration.", 0);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await performFetch(path, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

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
    throw new ApiError(formatErrorStatus(response.status, payload.message), response.status);
  }
  if (!body) return undefined as T;
  return payload as T;
}

function jsonBody(value: unknown): Pick<RequestInit, "method" | "body"> {
  return { method: "POST", body: JSON.stringify(value) };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const api = {
  health: () => request<HealthStatus>("/health/ready"),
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
  downloadBackup: async (): Promise<{ blob: Blob; filename: string }> => {
    const response = await performFetch("/system/backup", {
      method: "GET",
      headers: { Accept: "application/octet-stream, application/json" },
    });
    if (!response.ok) {
      let message: unknown;
      try {
        const parsed = (await response.json()) as { message?: unknown };
        message = parsed.message;
      } catch {
        // non-JSON error
      }
      throw new ApiError(formatErrorStatus(response.status, message), response.status);
    }
    const disposition = response.headers.get("content-disposition") || "";
    const match = /filename="([^"]+)"/.exec(disposition);
    const filename = match?.[1] || `factory-traffic-backup-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.db`;
    return { blob: await response.blob(), filename };
  },
  restoreBackup: async (file: File): Promise<RestoreResult> => {
    if (file.size < 100) {
      throw new ApiError("Selected file is too small to be a valid SQLite backup.", 400);
    }
    if (file.size > MAX_RESTORE_BYTES) {
      throw new ApiError("Backup file exceeds the 2.5 MiB upload limit.", 400);
    }
    const buffer = await file.arrayBuffer();
    const data_base64 = arrayBufferToBase64(buffer);
    return request<RestoreResult>("/system/restore", jsonBody({
      filename: file.name,
      data_base64,
    }));
  },
};
