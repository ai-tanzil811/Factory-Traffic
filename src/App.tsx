import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import {
  api,
  DIRECTIONS,
  isAuthError,
  MAX_RESTORE_BYTES,
  VEHICLES,
} from "./lib/api";
import type {
  AuditRecord,
  Direction,
  HealthStatus,
  JunctionState,
  JunctionSummary,
  Signal,
  VehicleType,
} from "./lib/api";

type View = "Live console" | "Audit history" | "Junctions";
type ControllerResponse = "ACK" | "NACK" | "OFFLINE" | "DELAYED_ACK";
type ConnectionState = "connecting" | "online" | "degraded" | "offline" | "unauthorized";

const directionLabels: Record<Direction, string> = {
  NORTH: "North",
  SOUTH: "South",
  EAST: "East",
  WEST: "West",
};

const directionShort: Record<Direction, string> = {
  NORTH: "N",
  SOUTH: "S",
  EAST: "E",
  WEST: "W",
};

const vehicleLabels: Record<VehicleType, string> = {
  EMPLOYEE_VEHICLE: "Employee vehicle",
  FORKLIFT: "Forklift",
  TRUCK: "Truck",
  EMERGENCY: "Emergency",
};

const AUDIT_EVENT_TYPES = [
  "JUNCTION_CREATED",
  "VEHICLE_ARRIVED",
  "VEHICLE_CLEARED",
  "COMMAND",
  "CONTROLLER_RESPONSE",
  "TRANSITION_PHASE",
  "CRASH_RECOVERY",
  "CONTROLLER_TIMEOUT",
  "MANUAL_EXPIRED",
  "BACKUP_RESTORED",
  "EVENT_REJECTED",
  "EVENT_STALE",
  "EVENT_DUPLICATE",
] as const;

const iconPaths: Record<string, ReactNode> = {
  live: <><path d="M4 12a8 8 0 0 1 8-8m0 16a8 8 0 0 0 8-8" /><circle cx="12" cy="12" r="3" /></>,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></>,
  junction: <><path d="M4 4v16M20 4v16M4 9h16M4 15h16" /><path d="m9 6 3-3 3 3M9 18l3 3 3-3" /></>,
  check: <path d="m5 12 4 4L19 6" />,
  chevron: <path d="m9 18 6-6-6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  bolt: <path d="m13 2-9 12h7l-1 8 9-12h-7Z" />,
  shield: <path d="M12 3 5 6v5c0 4.7 2.8 8 7 10 4.2-2 7-5.3 7-10V6Z" />,
  radio: <><circle cx="12" cy="12" r="2" /><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2" /></>,
  filter: <path d="M4 6h16M7 12h10M10 18h4" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  download: <><path d="M12 3v12m0 0-4-4m4 4 4-4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></>,
  upload: <><path d="M12 15V3m0 0-4 4m4-4 4 4" /><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></>,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {iconPaths[name]}
    </svg>
  );
}

function SignalLight({ value, actual = true }: { value: Signal; actual?: boolean }) {
  return (
    <span
      className={`signal-dot signal-${value.toLowerCase()} ${actual ? "active" : ""}`}
      aria-label={value}
      title={value}
    />
  );
}

function formatEvent(value: string) {
  return value.toLowerCase().split("_").map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
}

function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatTimestampFull(timestamp: number) {
  return new Date(timestamp).toLocaleString([], {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function phaseAxis(state: JunctionState) {
  if (state.transition_phase === "GREEN") {
    return state.active_axis === "NORTH_SOUTH" ? "North / South" : "East / West";
  }
  if (state.pending_axis === "NORTH_SOUTH") return "North / South";
  if (state.pending_axis === "EAST_WEST") return "East / West";
  return "No active axis";
}

function phaseCountdown(state: JunctionState, now: number) {
  if (!state.phase_ends_at) return "—";
  return String(Math.max(0, Math.ceil((state.phase_ends_at - now) / 1000))).padStart(2, "0");
}

function Intersection({ state, now }: { state: JunctionState; now: number }) {
  const matching = DIRECTIONS.filter(direction =>
    state.actual_state[direction] === state.desired_state[direction]).length;
  const maxQueue = Math.max(1, ...DIRECTIONS.map(direction => state.queues[direction]?.length || 0));
  const phases = ["GREEN", "YELLOW", "ALL_RED"];

  return (
    <div className="intersection-wrap">
      <div className="direction-switcher">
        <span>Controller-confirmed simulation</span>
        <strong className={`status-text ${state.controller_status === "ONLINE" ? "online" : "degraded"}`}>
          <i />
          {formatEvent(state.controller_status)}
        </strong>
      </div>
      <div className="exploration-stage evolved-stage">
        <div className="movement-ledger">
          <div className="ledger-head"><span>Approach</span><span>Queue</span><span>Signal proof</span></div>
          {DIRECTIONS.map(direction => {
            const queue = state.queues[direction] || [];
            const actual = state.actual_state[direction];
            const desired = state.desired_state[direction];
            return (
              <div className={`movement-row ${actual === "GREEN" ? "moving" : ""}`} key={direction}>
                <span className="approach">
                  <i>{directionShort[direction]}</i>
                  <strong>{directionLabels[direction]}</strong>
                </span>
                <span className="queue-bar" aria-label={`${directionLabels[direction]} queue ${queue.length}`}>
                  <i style={{ width: `${Math.min(100, queue.length / maxQueue * 100)}%` }} />
                  <b>{queue.length}</b>
                </span>
                <span className="proof">
                  <span title={`Actual: ${actual}`}><SignalLight value={actual} />A</span>
                  <em />
                  <span title={`Desired: ${desired}`}><SignalLight value={desired} actual={false} />D</span>
                </span>
              </div>
            );
          })}
        </div>
        <div className="phase-spine">
          <div className="spine-heading"><span>Live phase</span><strong>{phaseAxis(state)}</strong></div>
          <div className="countdown-orbit">
            <span>{state.pending_controller_command ? "Awaiting ACK" : "Phase ends in"}</span>
            <strong>{phaseCountdown(state, now)}</strong>
            <small>seconds</small>
          </div>
          <div className="phase-sequence">
            {phases.map((phase, index) => {
              const activeIndex = phases.indexOf(state.transition_phase);
              const className = index === activeIndex ? "current" : index < activeIndex ? "complete" : "";
              return <span className={className} key={phase}>{formatEvent(phase)}<i /></span>;
            })}
          </div>
          <div className={`agreement-stamp ${matching === DIRECTIONS.length ? "" : "disagreement"}`}>
            <Icon name={matching === DIRECTIONS.length ? "check" : "shield"} size={15} />
            <span>
              <strong>{matching} of {DIRECTIONS.length} actual/desired matches</strong>
              <small>{state.pending_controller_command ? "Controller acknowledgement pending" : "Simulated state comparison"}</small>
            </span>
          </div>
        </div>
      </div>
      <div className="creative-note">
        <strong>Simulation only</strong>
        <span>No physical controller or machinery is connected. Actual state changes only after a simulated controller acknowledgement.</span>
      </div>
    </div>
  );
}

function AuditTable({
  records,
  compact = false,
  loading = false,
}: {
  records: AuditRecord[];
  compact?: boolean;
  loading?: boolean;
}) {
  const rows = compact ? records.slice(0, 5) : records;
  return (
    <div className={compact ? "compact-audit" : "audit-page"}>
      <div className="table-scroll">
        <table>
          <thead>
            <tr><th>Timestamp</th><th>Event</th><th>Direction</th><th>Mode</th><th>State</th><th>Reason</th></tr>
          </thead>
          <tbody>
            {rows.map(record => (
              <tr key={record.id}>
                <td className="mono" title={formatTimestampFull(record.timestamp)}>
                  {compact ? formatTime(record.timestamp) : formatTimestampFull(record.timestamp)}
                </td>
                <td><span className="event-dot" />{formatEvent(record.event_type)}</td>
                <td>{record.direction ? directionLabels[record.direction] : "—"}</td>
                <td><span className="table-mode">{record.mode ? formatEvent(record.mode) : "—"}</span></td>
                <td className="mono change">{record.from_state && record.to_state
                  ? `${formatEvent(record.from_state)} → ${formatEvent(record.to_state)}`
                  : "—"}</td>
                <td className="muted-cell">{record.reason || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {loading && rows.length === 0 && (
          <div className="empty-state">
            <span className="spinner dark" />
            Loading audit history…
          </div>
        )}
        {!loading && rows.length === 0 && (
          <div className="empty-state">No events recorded yet.<span>Events will appear here as the simulation runs.</span></div>
        )}
      </div>
    </div>
  );
}

function ControlPanel({
  state,
  busy,
  onTelemetry,
  onCommand,
  onController,
  onStress,
}: {
  state: JunctionState | null;
  busy: boolean;
  onTelemetry: (eventType: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED", direction: Direction, vehicle: VehicleType) => void;
  onCommand: (command: { type: "MANUAL_GREEN_REQUEST"; direction: Direction } | { type: "RETURN_TO_AUTOMATIC" }) => void;
  onController: (status: ControllerResponse) => void;
  onStress: () => void;
}) {
  const [direction, setDirection] = useState<Direction>("NORTH");
  const [vehicle, setVehicle] = useState<VehicleType>("TRUCK");
  const [eventType, setEventType] = useState<"VEHICLE_ARRIVED" | "VEHICLE_CLEARED">("VEHICLE_ARRIVED");
  const pendingCommand = state?.pending_controller_command;

  return (
    <aside className="control-panel">
      <div className="panel-heading">
        <div><span className="eyebrow">Operator controls</span><h2>Simulation controls</h2></div>
        <span className="safety-lock"><Icon name="shield" size={14} />Simulation</span>
      </div>
      <section className="control-section">
        <div className="section-title"><span>Vehicle telemetry</span><small>Test data</small></div>
        <div className="field-grid">
          <label>Direction
            <select value={direction} onChange={event => setDirection(event.target.value as Direction)}>
              {DIRECTIONS.map(item => <option key={item} value={item}>{directionLabels[item]}</option>)}
            </select>
          </label>
          <label>Event
            <select value={eventType} onChange={event => setEventType(event.target.value as typeof eventType)}>
              <option value="VEHICLE_ARRIVED">Vehicle arrived</option>
              <option value="VEHICLE_CLEARED">Vehicle cleared</option>
            </select>
          </label>
          <label className="vehicle-type-field">Vehicle type
            <select value={vehicle} onChange={event => setVehicle(event.target.value as VehicleType)} disabled={eventType === "VEHICLE_CLEARED"}>
              {VEHICLES.map(item => <option key={item} value={item}>{vehicleLabels[item]}</option>)}
            </select>
          </label>
        </div>
        <div className="button-row">
          <button className="btn primary" disabled={!state || busy} onClick={() => onTelemetry(eventType, direction, vehicle)}>
            <Icon name={eventType === "VEHICLE_ARRIVED" ? "plus" : "check"} size={16} />
            {eventType === "VEHICLE_ARRIVED" ? "Submit arrival" : "Submit clearance"}
          </button>
          <button className="btn secondary" disabled={!state || busy} onClick={() => onTelemetry("VEHICLE_ARRIVED", direction, "EMERGENCY")}>
            <Icon name="bolt" size={16} />Emergency arrival
          </button>
        </div>
      </section>
      <section className="control-section">
        <div className="section-title"><span>Manual override</span><small>Simulation only</small></div>
        <button
          className="manual-request"
          disabled={!state || busy || state.mode === "FAIL_SAFE" || state.mode === "DEGRADED" || state.mode === "EMERGENCY"}
          onClick={() => onCommand({ type: "MANUAL_GREEN_REQUEST", direction })}
        >
          <span><i />Request green · {directionLabels[direction]}</span><Icon name="chevron" size={16} />
        </button>
        <button
          className="text-action"
          disabled={!state || busy || state.mode !== "MANUAL"}
          onClick={() => onCommand({ type: "RETURN_TO_AUTOMATIC" })}
        >
          Return to automatic<span>{state?.mode === "MANUAL" ? "Manual mode active" : "Manual mode is not active"}</span>
        </button>
      </section>
      <section className="control-section">
        <div className="section-title"><span>Controller simulator</span><small>{pendingCommand ? "ACK required" : "No pending command"}</small></div>
        <div className="segmented">
          {(["ACK", "NACK", "OFFLINE", "DELAYED_ACK"] as const).map(status => (
            <button
              key={status}
              disabled={!pendingCommand || busy}
              title={status === "DELAYED_ACK" ? "Keep the current command pending" : `Simulate ${status}`}
              onClick={() => onController(status)}
            >
              {status === "DELAYED_ACK" ? "Delayed" : status}
            </button>
          ))}
        </div>
        {pendingCommand && <p className="pending-command">Pending command <code>{pendingCommand.command_id.slice(0, 8)}</code></p>}
      </section>
      <section className="stress-section">
        <div className="stress-copy"><span><Icon name="bolt" size={16} />Concurrent event check</span><p>Submit competing test events through the API.</p></div>
        <button className="btn stress" disabled={!state || busy} onClick={onStress}>
          {busy ? <><span className="spinner" />Submitting…</> : "Run event test"}
        </button>
      </section>
    </aside>
  );
}

function deriveJunctionId(name: string): string {
  return name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
}

function JunctionsView({
  junctions,
  selectedId,
  busy,
  health,
  onSelect,
  onCreate,
  onDownloadBackup,
  onRestoreBackup,
}: {
  junctions: JunctionSummary[];
  selectedId: string;
  busy: boolean;
  health: ConnectionState;
  onSelect: (id: string) => void;
  onCreate: (id: string, name: string) => Promise<boolean>;
  onDownloadBackup: () => Promise<void>;
  onRestoreBackup: (file: File) => Promise<boolean>;
}) {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [customId, setCustomId] = useState("");
  const [idEdited, setIdEdited] = useState(false);
  const [formError, setFormError] = useState("");

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effectiveId = idEdited ? customId.trim() : deriveJunctionId(name);

  useEffect(() => {
    if (!showForm) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setShowForm(false);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showForm]);

  function openCreateModal() {
    setName("");
    setCustomId("");
    setIdEdited(false);
    setFormError("");
    setShowForm(true);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || trimmedName.length > 120) {
      setFormError("Enter a junction name between 1 and 120 characters.");
      return;
    }
    if (!effectiveId || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(effectiveId)) {
      setFormError("Junction ID must start with a letter or number and contain only A-Z, 0-9, '-' or '_'.");
      return;
    }
    setFormError("");
    const created = await onCreate(effectiveId, trimmedName);
    if (!created) return;
    setName("");
    setCustomId("");
    setIdEdited(false);
    setShowForm(false);
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    setRestoreError("");
    setConfirmRestore(false);
    const file = event.target.files?.[0] || null;
    if (!file) {
      setRestoreFile(null);
      return;
    }
    if (file.size < 100) {
      setRestoreError("Selected file is too small to be a valid SQLite backup.");
      setRestoreFile(null);
      return;
    }
    if (file.size > MAX_RESTORE_BYTES) {
      setRestoreError("Backup file exceeds the 2.5 MiB upload limit.");
      setRestoreFile(null);
      return;
    }
    setRestoreFile(file);
  }

  async function handleRestoreSubmit() {
    if (!restoreFile) {
      setRestoreError("Select a .db SQLite backup file first.");
      return;
    }
    setRestoreError("");
    const ok = await onRestoreBackup(restoreFile);
    if (ok) {
      setRestoreFile(null);
      setConfirmRestore(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  const actionsDisabled = busy || health === "offline" || health === "unauthorized";

  return (
    <div className="management-page">
      <div className="page-intro">
        <div><span className="eyebrow">Network configuration</span><h1>Junction management</h1><p>Manage simulated junctions and SQLite persistence stored on the API volume.</p></div>
        <button className="btn primary" onClick={openCreateModal} disabled={actionsDisabled}><Icon name="plus" size={16} />Create junction</button>
      </div>
      {junctions.length ? (
        <div className="junction-list">
          {junctions.map(junction => (
            <button key={junction.id} className="junction-row" onClick={() => onSelect(junction.id)}>
              <span className="junction-letter">{junction.id.slice(0, 1)}</span>
              <span className="junction-name"><strong>{junction.name}</strong><small>Junction ID: {junction.id}</small></span>
              <span className={`status-text ${junction.controller_status === "ONLINE" ? "online" : "degraded"}`}><i />{formatEvent(junction.controller_status)}</span>
              <span><small>Queue</small><strong>{junction.id === selectedId ? "Active in console" : "Open"}</strong></span>
              <span><small>Mode</small><strong>{formatEvent(junction.mode)}</strong></span>
              <Icon name="chevron" size={18} />
            </button>
          ))}
        </div>
      ) : (
        <div className="empty-state">No junctions configured.<span>Create a junction to begin the simulation.</span></div>
      )}

      <section className="backup-panel" aria-labelledby="backup-heading">
        <div className="backup-header">
          <div>
            <span className="eyebrow">SQLite database</span>
            <h2 id="backup-heading">Backup &amp; restore</h2>
            <p>Download a consistent SQLite snapshot or restore a validated backup file. On Render Free, database changes can be lost when the service spins down, restarts, or redeploys.</p>
          </div>
          <button
            type="button"
            className="btn secondary"
            disabled={actionsDisabled}
            onClick={() => void onDownloadBackup()}
          >
            <Icon name="download" size={16} />
            {busy ? "Working…" : "Download backup (.db)"}
          </button>
        </div>

        <div className="restore-box">
          <label className="file-picker">
            <span>Restore from SQLite backup file (.db, max 2.5 MiB)</span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".db,.sqlite,.sqlite3,application/octet-stream"
              onChange={handleFileChange}
              disabled={actionsDisabled}
            />
          </label>
          {restoreFile && (
            <div className="restore-confirm">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={confirmRestore}
                  onChange={event => setConfirmRestore(event.target.checked)}
                />
                <span>Replace live junctions and audit history with <code>{restoreFile.name}</code></span>
              </label>
              <button
                type="button"
                className="btn emergency-inline"
                disabled={actionsDisabled || !confirmRestore}
                onClick={() => void handleRestoreSubmit()}
              >
                <Icon name="upload" size={16} />
                {busy ? "Restoring…" : "Validate & restore"}
              </button>
            </div>
          )}
          {restoreError && <p className="inline-error" role="alert">{restoreError}</p>}
        </div>
      </section>

      {showForm && (
        <div className="modal-backdrop" onMouseDown={() => setShowForm(false)}>
          <form
            className="create-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-junction-title"
            onMouseDown={event => event.stopPropagation()}
            onSubmit={submit}
          >
            <div className="modal-title">
              <div><span className="eyebrow">Network configuration</span><h2 id="create-junction-title">Create junction</h2></div>
              <button type="button" onClick={() => setShowForm(false)} aria-label="Close"><Icon name="close" /></button>
            </div>
            <label>
              Junction name
              <input
                required
                autoFocus
                maxLength={120}
                value={name}
                onChange={event => {
                  setName(event.target.value);
                  setFormError("");
                }}
                placeholder="e.g. Junction B"
              />
            </label>
            <label>
              Junction ID
              <input
                required
                maxLength={64}
                value={effectiveId}
                onChange={event => {
                  setCustomId(event.target.value);
                  setIdEdited(true);
                  setFormError("");
                }}
                placeholder="e.g. JUNCTION-B"
              />
            </label>
            <small className="modal-hint">Alphanumeric characters, hyphens, and underscores only (64 chars max).</small>
            {formError && <p className="inline-error" role="alert">{formError}</p>}
            <div className="modal-actions">
              <button type="button" className="btn secondary" onClick={() => setShowForm(false)}>Cancel</button>
              <button className="btn primary" disabled={busy || !name.trim()}>{busy ? "Creating…" : "Create junction"}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<View>("Live console");
  const [junctions, setJunctions] = useState<JunctionSummary[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [state, setState] = useState<JunctionState | null>(null);
  const [history, setHistory] = useState<AuditRecord[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<ConnectionState>("connecting");
  const [healthMeta, setHealthMeta] = useState<HealthStatus | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [refreshKey, setRefreshKey] = useState(0);
  const [filterEvent, setFilterEvent] = useState("");
  const [filterDirection, setFilterDirection] = useState("");
  const [filterMode, setFilterMode] = useState("");
  const [search, setSearch] = useState("");
  const noticeTimer = useRef<number | null>(null);

  const filteredHistory = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return history;
    return history.filter(record =>
      [record.event_type, record.direction, record.mode, record.reason]
        .some(value => value?.toLowerCase().includes(query)),
    );
  }, [history, search]);

  const notify = useCallback((message: string) => {
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    setNotice(message);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3500);
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(timer);
      if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    async function poll() {
      let pausePolling = false;
      try {
        const [listResult, healthResult] = await Promise.all([api.listJunctions(), api.health()]);
        if (!active) return;

        const nextSelectedId = selectedId && listResult.junctions.some(item => item.id === selectedId)
          ? selectedId
          : listResult.junctions[0]?.id || "";

        setJunctions(listResult.junctions);
        if (nextSelectedId !== selectedId) {
          setSelectedId(nextSelectedId);
        }

        if (nextSelectedId) {
          setHistoryLoading(true);
          const [nextState, historyResult] = await Promise.all([
            api.getState(nextSelectedId),
            api.getHistory(nextSelectedId, {
              event_type: filterEvent,
              direction: filterDirection,
              mode: filterMode,
            }),
          ]);
          if (!active) return;
          setState(nextState);
          setHistory(historyResult.history);
          setUpdatedAt(Date.now());
        } else {
          setState(null);
          setHistory([]);
        }

        setHealthMeta(healthResult);
        if (healthResult.status === "ready") {
          setHealth(healthResult.worker === "degraded" ? "degraded" : "online");
        } else {
          setHealth("offline");
        }
        setConnectionError("");
      } catch (error) {
        if (!active) return;
        setHealthMeta(null);
        if (isAuthError(error)) {
          setHealth("unauthorized");
          setConnectionError(error.message);
          pausePolling = true;
        } else {
          setHealth("offline");
          setConnectionError(error instanceof Error ? error.message : "The API is unavailable.");
        }
      } finally {
        if (active) {
          setInitialLoading(false);
          setHistoryLoading(false);
          if (!pausePolling) {
            timer = window.setTimeout(poll, 2000);
          }
        }
      }
    }

    void poll();
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [selectedId, filterEvent, filterDirection, filterMode, refreshKey]);

  async function perform(task: () => Promise<unknown>, message: string): Promise<boolean> {
    setBusy(true);
    setActionError("");
    setNotice("");
    try {
      await task();
      notify(message);
      setRefreshKey(value => value + 1);
      return true;
    } catch (error) {
      if (isAuthError(error)) {
        setHealth("unauthorized");
        setConnectionError(error.message);
      }
      setActionError(error instanceof Error ? error.message : "The request could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  function submitTelemetry(eventType: "VEHICLE_ARRIVED" | "VEHICLE_CLEARED", direction: Direction, vehicle: VehicleType) {
    if (!state || !selectedId) return;
    const waiting = state.queues[direction]?.[0];
    if (eventType === "VEHICLE_CLEARED" && !waiting) {
      setActionError(`There is no vehicle waiting in the ${directionLabels[direction]} queue.`);
      return;
    }
    void perform(
      () => api.submitTelemetry({
        event_type: eventType,
        junction_id: selectedId,
        vehicle_id: eventType === "VEHICLE_CLEARED" ? waiting!.vehicle_id : `vehicle-${crypto.randomUUID().slice(0, 12)}`,
        vehicle_type: eventType === "VEHICLE_CLEARED" ? waiting!.vehicle_type : vehicle,
        sequence_no: Date.now(),
        timestamp: new Date().toISOString(),
        direction,
      }),
      `${formatEvent(eventType)} submitted`,
    );
  }

  function submitCommand(command: { type: "MANUAL_GREEN_REQUEST"; direction: Direction } | { type: "RETURN_TO_AUTOMATIC" }) {
    if (!selectedId) return;
    void perform(() => api.command(selectedId, command), `${formatEvent(command.type)} accepted`);
  }

  function submitControllerResponse(status: ControllerResponse) {
    const commandId = state?.pending_controller_command?.command_id;
    if (!selectedId || !commandId) return;
    void perform(
      () => api.controllerResponse(selectedId, commandId, status),
      status === "ACK" ? "Simulated controller acknowledged the command" : `Simulated controller returned ${formatEvent(status)}`,
    );
  }

  async function createJunction(id: string, name: string) {
    return perform(async () => {
      await api.createJunction(id, name);
      setSelectedId(id);
      setView("Live console");
    }, "Junction created");
  }

  async function downloadBackup() {
    await perform(async () => {
      const { blob, filename } = await api.downloadBackup();
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      } finally {
        URL.revokeObjectURL(url);
      }
    }, "SQLite backup downloaded");
  }

  async function restoreBackup(file: File): Promise<boolean> {
    return perform(async () => {
      const result = await api.restoreBackup(file);
      setSelectedId("");
      notify(`Restored ${result.junctions_count} junction(s) and ${result.audit_count} audit record(s)`);
    }, "Database restored from backup");
  }

  function runStressCheck() {
    if (!selectedId) return;
    const events: Array<[VehicleType, Direction]> = [
      ["TRUCK", "NORTH"],
      ["FORKLIFT", "EAST"],
      ["EMPLOYEE_VEHICLE", "SOUTH"],
      ["TRUCK", "WEST"],
    ];
    void perform(
      () => Promise.all(events.map(([vehicle, direction], index) => api.submitTelemetry({
        event_type: "VEHICLE_ARRIVED",
        junction_id: selectedId,
        vehicle_id: `test-${crypto.randomUUID().slice(0, 10)}-${index}`,
        vehicle_type: vehicle,
        sequence_no: Date.now() + index,
        timestamp: new Date().toISOString(),
        direction,
      }))),
      "Concurrent telemetry events submitted",
    );
  }

  const totalQueue = state
    ? DIRECTIONS.reduce((total, direction) => total + (state.queues[direction]?.length || 0), 0)
    : 0;
  const stateMatches = state
    ? DIRECTIONS.filter(direction => state.actual_state[direction] === state.desired_state[direction]).length
    : 0;
  const activeError = actionError || connectionError;

  const healthLabel =
    health === "online"
      ? `API & worker ready${healthMeta?.db === "ok" ? "" : ""}`
      : health === "degraded"
        ? "Worker degraded"
        : health === "connecting"
          ? "Connecting"
          : health === "unauthorized"
            ? "Session expired"
            : "API offline";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark"><i /><i /><i /></span>
          <div><strong>Flowguard</strong><span>Operator console · Simulation only</span></div>
        </div>
        <nav aria-label="Main navigation">
          {(["Live console", "Audit history", "Junctions"] as const).map((item, index) => (
            <button
              key={item}
              className={view === item ? "active" : ""}
              aria-current={view === item ? "page" : undefined}
              onClick={() => setView(item)}
            >
              <Icon name={["live", "history", "junction"][index]} size={16} />
              <span>{item}</span>
            </button>
          ))}
        </nav>
        <div className="top-status">
          <span className={`feed-health ${health}`} title={`DB: ${healthMeta?.db || "unknown"} · Worker: ${healthMeta?.worker || "unknown"}`}>
            <Icon name="radio" size={16} />
            <i />
            {healthLabel}
          </span>
          {junctions.length > 0 && (
            <label className="junction-select">
              <span className="sr-only">Active junction</span>
              <select aria-label="Active junction" value={selectedId} onChange={event => setSelectedId(event.target.value)}>
                {junctions.map(junction => <option key={junction.id} value={junction.id}>{junction.name}</option>)}
              </select>
            </label>
          )}
        </div>
      </header>
      <div className="safety-bar" role="region" aria-label="Simulation safety and readiness status">
        <div className="mode-block"><span>Operating mode</span><strong><i />{state ? formatEvent(state.mode) : "No junction"}</strong></div>
        <div className="safety-metric"><span>Controller</span><strong className={state?.controller_status === "ONLINE" ? "online" : ""}><i />{state ? formatEvent(state.controller_status) : "—"}</strong></div>
        <div className="safety-metric"><span>Transition phase</span><strong>{state ? `${formatEvent(state.transition_phase)} · ${phaseAxis(state)}` : "—"}</strong></div>
        <div className="safety-metric"><span>Remaining</span><strong className="mono">{state ? `${phaseCountdown(state, now)}s` : "—"}</strong></div>
        <div className="safe-message">
          <Icon name="shield" size={16} />
          <span>
            <strong>SIMULATION ONLY — NOT FOR PHYSICAL EQUIPMENT CONTROL</strong>
            <small>{state ? `${stateMatches} of 4 actual/desired states match` : "SQLite + simulated worker"}</small>
          </span>
        </div>
      </div>
      <main className="content" id="root-main">
        {health === "unauthorized" && (
          <div className="alert-banner auth-banner" role="alert">
            <Icon name="shield" size={16} />
            <span>{connectionError || "Cloudflare Access session expired. Re-authenticate to continue operating the console."}</span>
            <button type="button" className="btn secondary compact-btn" onClick={() => window.location.reload()}>
              Re-authenticate
            </button>
            <button type="button" className="btn secondary compact-btn" onClick={() => setRefreshKey(value => value + 1)}>
              Retry
            </button>
          </div>
        )}
        {activeError && health !== "unauthorized" && (
          <div className="alert-banner" role="alert">
            <Icon name="shield" size={16} />
            <span>{activeError}</span>
            <button type="button" aria-label="Dismiss error" onClick={() => { setActionError(""); setConnectionError(""); }}>
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
        {view === "Live console" && (
          initialLoading ? (
            <section className="empty-dashboard" aria-busy="true">
              <span className="spinner dark" />
              <span className="eyebrow">Factory traffic simulation</span>
              <h1>Connecting to operator API…</h1>
              <p>Verifying Cloudflare Access session, SQLite readiness, and simulated worker health.</p>
            </section>
          ) : state ? (
            <>
              <div className="live-grid">
                <section className="junction-panel">
                  <div className="panel-heading junction-title">
                    <div><span className="eyebrow">Live simulated state</span><h1>{state.name}</h1></div>
                    <div className="phase-status">
                      <span><i />{formatEvent(state.transition_phase)}</span>
                      <strong>{phaseAxis(state)}</strong>
                    </div>
                  </div>
                  <Intersection state={state} now={now} />
                  <div className="telemetry-strip">
                    <div><span>Total queue</span><strong>{totalQueue} <small>vehicles</small></strong></div>
                    <div><span>Pending command</span><strong>{state.pending_controller_command ? "Yes" : "No"}</strong></div>
                    <div><span>Last refresh</span><strong>{updatedAt ? formatTime(updatedAt) : "—"}</strong></div>
                    <div><span>State agreement</span><strong className={stateMatches === 4 ? "healthy" : ""}>{stateMatches} / 4</strong></div>
                  </div>
                </section>
                <ControlPanel
                  state={state}
                  busy={busy}
                  onTelemetry={submitTelemetry}
                  onCommand={submitCommand}
                  onController={submitControllerResponse}
                  onStress={runStressCheck}
                />
              </div>
              <section className="recent-section">
                <div className="recent-heading">
                  <div><span className="eyebrow">Persisted API events</span><h2>Recent activity</h2></div>
                  <button className="link-button" onClick={() => setView("Audit history")}>View audit history <Icon name="chevron" size={14} /></button>
                </div>
                <AuditTable records={history} compact loading={historyLoading} />
              </section>
            </>
          ) : (
            <section className="empty-dashboard">
              <span className="brand-mark"><i /><i /><i /></span>
              <span className="eyebrow">Factory traffic simulation</span>
              <h1>
                {health === "unauthorized"
                  ? "Authentication required"
                  : health === "offline"
                    ? "API connection unavailable"
                    : "No junction configured"}
              </h1>
              <p>
                {health === "unauthorized"
                  ? "Your Cloudflare Access session could not be verified. Reload the page to sign in again."
                  : health === "offline"
                    ? "Check API health and deployment configuration, then retry."
                    : "Create a junction to start a simulated traffic session."}
              </p>
              <div>
                {health === "unauthorized" ? (
                  <button className="btn primary" onClick={() => window.location.reload()}>Re-authenticate</button>
                ) : (
                  <button className="btn primary" onClick={() => setView("Junctions")} disabled={health === "offline"}>
                    <Icon name="plus" size={16} />Manage junctions
                  </button>
                )}
                <button className="btn secondary" onClick={() => setRefreshKey(value => value + 1)}>Retry connection</button>
              </div>
            </section>
          )
        )}
        {view === "Audit history" && (
          <section className="history-view">
            <div className="page-intro">
              <div><span className="eyebrow">Operational record</span><h1>Audit &amp; event history</h1><p>Events returned from the API for the selected junction.</p></div>
              <span className="record-count">{filteredHistory.length} records · up to 100 newest</span>
            </div>
            <div className="filter-bar">
              <label className="search-field"><Icon name="filter" size={16} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Filter loaded events…" /></label>
              <select aria-label="Event type" value={filterEvent} onChange={event => setFilterEvent(event.target.value)}>
                <option value="">All event types</option>
                {AUDIT_EVENT_TYPES.map(item => <option key={item} value={item}>{formatEvent(item)}</option>)}
              </select>
              <select aria-label="Direction" value={filterDirection} onChange={event => setFilterDirection(event.target.value)}>
                <option value="">All directions</option>
                {DIRECTIONS.map(item => <option key={item} value={item}>{directionLabels[item]}</option>)}
              </select>
              <select aria-label="Mode" value={filterMode} onChange={event => setFilterMode(event.target.value)}>
                <option value="">All modes</option>
                {["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED", "FAIL_SAFE"].map(item => <option key={item} value={item}>{formatEvent(item)}</option>)}
              </select>
            </div>
            <AuditTable records={filteredHistory} loading={historyLoading} />
          </section>
        )}
        {view === "Junctions" && (
          <JunctionsView
            junctions={junctions}
            selectedId={selectedId}
            busy={busy}
            health={health}
            onSelect={id => { setSelectedId(id); setView("Live console"); }}
            onCreate={createJunction}
            onDownloadBackup={downloadBackup}
            onRestoreBackup={restoreBackup}
          />
        )}
      </main>
      {notice && (
        <div className="toast" role="status" aria-live="polite">
          <span><Icon name="check" size={16} /></span>
          <div><strong>Request complete</strong><small>{notice}</small></div>
          <button type="button" onClick={() => setNotice("")} aria-label="Dismiss notification"><Icon name="close" size={15} /></button>
        </div>
      )}
    </div>
  );
}
