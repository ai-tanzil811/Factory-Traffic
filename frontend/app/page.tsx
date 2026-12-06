"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL || "http://localhost:8080";
const LANES = ["NORTH", "SOUTH", "EAST", "WEST"] as const;
const VEHICLES = ["EMPLOYEE_VEHICLE", "FORKLIFT", "TRUCK", "EMERGENCY"] as const;
type Lane = (typeof LANES)[number];
type Vehicle = (typeof VEHICLES)[number];
type Signal = "RED" | "YELLOW" | "GREEN";
type Junction = {
  id: string;
  name: string;
  mode: string;
  controller_status: string;
  transition_phase: string;
  desired_state: Record<Lane, Signal>;
  actual_state: Record<Lane, Signal>;
  queues: Record<Lane, { vehicle_id: string; vehicle_type: Vehicle }[]>;
  pending_controller_command: { command_id: string; desired_state: Record<Lane, Signal> } | null;
};
type Audit = { id: number; timestamp: number; event_type: string; direction: Lane | null; mode: string | null; reason: string | null };
type JunctionOption = { id: string; name: string };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${url}`, {
    ...init,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try { payload = text ? JSON.parse(text) as Record<string, unknown> : {}; } catch { /* Surface below. */ }
  if (!response.ok) throw new Error(typeof payload.message === "string" ? payload.message : `API request failed (${response.status})`);
  return payload as T;
}

function Signal({ label, value, actual }: { label: string; value: Signal; actual: boolean }) {
  return <div className="signal-line"><span>{label}</span><b className={`signal ${value.toLowerCase()} ${actual ? "actual" : "desired"}`}><i />{value}</b></div>;
}

function DirectionCard({ lane, junction }: { lane: Lane; junction: Junction | null }) {
  const arrow: Record<Lane, string> = { NORTH: "↑", SOUTH: "↓", EAST: "→", WEST: "←" };
  return <article className={`lane-card lane-${lane.toLowerCase()}`}>
    <div className="lane-title"><span>{arrow[lane]}</span>{lane}</div>
    <Signal label="DESIRED" value={junction?.desired_state[lane] ?? "RED"} actual={false} />
    <Signal label="ACTUAL" value={junction?.actual_state[lane] ?? "RED"} actual />
  </article>;
}

export default function Home() {
  const [list, setList] = useState<JunctionOption[]>([]);
  const [id, setId] = useState("");
  const [state, setState] = useState<Junction | null>(null);
  const [history, setHistory] = useState<Audit[]>([]);
  const [tab, setTab] = useState<"live" | "history">("live");
  const [lane, setLane] = useState<Lane>("NORTH");
  const [vehicle, setVehicle] = useState<Vehicle>("TRUCK");
  const [action, setAction] = useState<"VEHICLE_ARRIVED" | "VEHICLE_CLEARED">("VEHICLE_ARRIVED");
  const [filterEvent, setFilterEvent] = useState("");
  const [filterLane, setFilterLane] = useState("");
  const [filterMode, setFilterMode] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [updated, setUpdated] = useState("");

  const refreshList = useCallback(async () => {
    const data = await api<{ junctions: JunctionOption[] }>("/api/junctions");
    let items = data.junctions;
    if (!items.length) {
      await api("/api/junctions", { method: "POST", body: JSON.stringify({ id: "A", name: "Junction A" }) });
      items = (await api<{ junctions: JunctionOption[] }>("/api/junctions")).junctions;
    }
    setList(items);
    setId((current) => current && items.some((item) => item.id === current) ? current : items[0].id);
  }, []);

  const refreshState = useCallback(async () => {
    if (!id) return;
    setState(await api<Junction>(`/api/junctions/${encodeURIComponent(id)}/state`));
  }, [id]);

  const refreshHistory = useCallback(async () => {
    if (!id) return;
    const query = new URLSearchParams({ limit: "100" });
    if (filterEvent) query.set("event_type", filterEvent);
    if (filterLane) query.set("direction", filterLane);
    if (filterMode) query.set("mode", filterMode);
    const data = await api<{ history: Audit[] }>(`/api/junctions/${encodeURIComponent(id)}/history?${query}`);
    setHistory(data.history);
  }, [id, filterEvent, filterLane, filterMode]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refreshList().catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "API unavailable"));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refreshList]);

  useEffect(() => {
    if (!id) return;
    let active = true;
    const refresh = async () => {
      try {
        const [nextState, records] = await Promise.all([
          api<Junction>(`/api/junctions/${encodeURIComponent(id)}/state`),
          (async () => {
            const query = new URLSearchParams({ limit: "100" });
            if (filterEvent) query.set("event_type", filterEvent);
            if (filterLane) query.set("direction", filterLane);
            if (filterMode) query.set("mode", filterMode);
            return api<{ history: Audit[] }>(`/api/junctions/${encodeURIComponent(id)}/history?${query}`);
          })(),
        ]);
        if (active) {
          setState(nextState);
          setHistory(records.history);
          setUpdated(new Date().toLocaleTimeString());
          setError("");
        }
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "API unavailable");
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [id, filterEvent, filterLane, filterMode]);

  async function perform(task: () => Promise<unknown>, message: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      await task();
      setNotice(message);
      await Promise.all([refreshState(), refreshList(), refreshHistory()]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Request failed");
    } finally { setBusy(false); }
  }

  async function submitTelemetry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!id) return;
    const existing = state?.queues[lane][0];
    if (action === "VEHICLE_CLEARED" && !existing) {
      setError(`There is no vehicle waiting in the ${lane} queue.`);
      return;
    }
    await perform(() => api("/api/telemetry/events", {
      method: "POST",
      body: JSON.stringify({
        event_id: crypto.randomUUID(),
        event_type: action,
        junction_id: id,
        vehicle_id: action === "VEHICLE_CLEARED" ? existing?.vehicle_id : `vehicle-${crypto.randomUUID().slice(0, 8)}`,
        vehicle_type: action === "VEHICLE_CLEARED" ? existing?.vehicle_type : vehicle,
        sequence_no: Date.now(),
        timestamp: new Date().toISOString(),
        direction: lane,
      }),
    }), `${action.replace(/_/g, " ")} submitted`);
  }

  async function controller(status: "ACK" | "NACK" | "OFFLINE" | "DELAYED_ACK") {
    const commandId = state?.pending_controller_command?.command_id;
    if (!commandId || !id) return;
    await perform(() => api("/api/controller/ack", {
      method: "POST",
      body: JSON.stringify({ junction_id: id, command_id: commandId, status }),
    }), status === "ACK" ? "Controller acknowledged the desired state" : `Controller returned ${status}`);
  }

  async function createJunction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = newName.trim();
    const newId = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!newId) return;
    await perform(async () => {
      await api("/api/junctions", { method: "POST", body: JSON.stringify({ id: newId, name }) });
      setId(newId);
      setNewName("");
    }, "Junction created");
  }

  async function stressTest() {
    const events = [
      ["TRUCK", "NORTH"], ["FORKLIFT", "EAST"], ["EMPLOYEE_VEHICLE", "SOUTH"], ["TRUCK", "WEST"],
    ] as const;
    await perform(async () => {
      await Promise.all(events.map(([type, direction], index) => api("/api/telemetry/events", {
        method: "POST",
        body: JSON.stringify({
          event_id: crypto.randomUUID(), event_type: "VEHICLE_ARRIVED", junction_id: id,
          vehicle_id: `stress-${Date.now()}-${index}`, vehicle_type: type,
          sequence_no: Date.now() + index, timestamp: new Date().toISOString(), direction,
        }),
      })));
    }, "Four concurrent events submitted");
  }

  const modeClass = state?.mode.toLowerCase().replace(/_/g, "-") ?? "loading";
  const canResumeAutomatic = Boolean(state
    && ["FAIL_SAFE", "DEGRADED"].includes(state.mode)
    && state.controller_status === "ONLINE"
    && !state.pending_controller_command
    && LANES.every((item) => state.actual_state[item] === "RED"));

  return <main className="shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-icon">FT</span><span><b>Factory Traffic</b><small>CONTROL SYSTEMS / 01</small></span></a>
      <div className="topbar-actions">
        <label className="selector-label">ACTIVE JUNCTION
          <select value={id} onChange={(event) => setId(event.target.value)}>{list.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        </label>
        <span className={`live-indicator ${error ? "offline" : ""}`}><i />{error ? "DISCONNECTED" : "LIVE POLLING"}</span>
      </div>
    </header>

    <section className="heading">
      <div><span className="eyebrow">OPERATIONS / TRAFFIC MANAGEMENT</span><h1>Junction overview</h1><p>Monitor signal phases, vehicle queues, and controller health.</p></div>
      <div className="heading-status"><span className={`mode mode-${modeClass}`}><i />{state?.mode ?? "CONNECTING"}</span><small>{updated ? `UPDATED ${updated}` : "WAITING FOR API"}</small></div>
    </section>

    {error && <div className="banner error" role="alert"><b>API CONNECTION ISSUE</b>{error}</div>}
    {notice && !error && <div className="banner success" role="status">{notice}</div>}
    {state?.mode === "FAIL_SAFE" && <div className="banner critical"><b>FAIL-SAFE MODE</b>Acknowledge the all-red command and verify the physical controller before returning to automatic mode.</div>}
    {state?.mode === "DEGRADED" && <div className="banner warning"><b>DEGRADED CONTROLLER</b>Controller response failed; operator attention is required.</div>}

    <section className="metrics">
      <Metric label="CONTROLLER" value={state?.controller_status ?? "UNKNOWN"} detail="PLC SIMULATOR" accent />
      <Metric label="CURRENT PHASE" value={state?.transition_phase ?? "—"} detail={state?.pending_controller_command ? "AWAITING RESPONSE" : "SIGNAL SEQUENCE"} />
      <Metric label="ACTIVE QUEUE" value={state ? String(Object.values(state.queues).reduce((sum, queue) => sum + queue.length, 0)) : "—"} detail="VEHICLES WAITING" />
      <Metric label="JUNCTION ID" value={state?.id ?? "—"} detail={state?.name ?? "SELECT A JUNCTION"} />
    </section>

    <nav className="tabs"><button className={tab === "live" ? "selected" : ""} onClick={() => setTab("live")}>Live operations</button><button className={tab === "history" ? "selected" : ""} onClick={() => setTab("history")}>Event history <span>{history.length}</span></button></nav>

    {tab === "live" ? <div className="columns">
      <section className="panel intersection-panel">
        <PanelHeading kicker="01 / SIGNAL STATUS" title="Intersection signals"><div className="legend"><i /> DESIRED <i /> ACTUAL</div></PanelHeading>
        <div className="intersection">
          <div className="road north"><DirectionCard lane="NORTH" junction={state} /></div>
          <div className="road east"><DirectionCard lane="EAST" junction={state} /></div>
          <div className="road south"><DirectionCard lane="SOUTH" junction={state} /></div>
          <div className="road west"><DirectionCard lane="WEST" junction={state} /></div>
          <div className="crossing"><span>N</span><span>E</span><span>S</span><span>W</span><b>FT<small>INTERLOCK</small></b></div>
        </div>
        <div className="queues">{LANES.map((item) => <div key={item}><span>{item}</span><b>{state?.queues[item].length ?? "—"}</b><small>WAITING</small></div>)}</div>
        {state?.pending_controller_command && <div className="pending">
          <div><small>PENDING CONTROLLER COMMAND</small><code>{state.pending_controller_command.command_id.slice(0, 18)}…</code></div>
          <button className="button green" disabled={busy} onClick={() => controller("ACK")}>ACKNOWLEDGE</button>
        </div>}
      </section>

      <section className="panel controls">
        <PanelHeading kicker="02 / OPERATOR ACTIONS" title="Simulation controls" />
        <form className="control-section" onSubmit={submitTelemetry}>
          <SectionTitle number="01" title="Vehicle telemetry" detail="Submit arrival or clearance events" />
          <div className="field-grid">
            <label>EVENT<select value={action} onChange={(event) => setAction(event.target.value as typeof action)}><option value="VEHICLE_ARRIVED">ARRIVAL</option><option value="VEHICLE_CLEARED">CLEARANCE</option></select></label>
            <label>VEHICLE<select value={vehicle} onChange={(event) => setVehicle(event.target.value as Vehicle)}>{VEHICLES.map((type) => <option key={type} value={type}>{type.replace(/_/g, " ")}</option>)}</select></label>
          </div>
          <label>DIRECTION<select value={lane} onChange={(event) => setLane(event.target.value as Lane)}>{LANES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <button className="button primary wide" disabled={busy || !id}>SUBMIT TELEMETRY <span>↗</span></button>
        </form>

        <div className="control-section">
          <SectionTitle number="02" title="Manual override" detail="Clearance sequence is always enforced" />
          <label>DIRECTION<select value={lane} onChange={(event) => setLane(event.target.value as Lane)}>{LANES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <button className="button secondary wide" disabled={busy || !id || state?.mode === "FAIL_SAFE" || state?.mode === "DEGRADED"} onClick={() => perform(
            () => api(`/api/junctions/${encodeURIComponent(id)}/commands`, { method: "POST", body: JSON.stringify({ type: "MANUAL_GREEN_REQUEST", direction: lane }) }),
            "Manual request accepted; waiting for clearance sequence",
          )}>REQUEST MANUAL GREEN</button>
          <button className="text-button" disabled={busy || (["FAIL_SAFE", "DEGRADED"].includes(state?.mode ?? "") && !canResumeAutomatic)} onClick={() => perform(
            () => api(`/api/junctions/${encodeURIComponent(id)}/commands`, { method: "POST", body: JSON.stringify({ type: "RETURN_TO_AUTOMATIC" }) }),
            "Returned to automatic mode",
          )}>RETURN TO AUTOMATIC →</button>
        </div>

        <div className="control-section">
          <SectionTitle number="03" title="Controller response" detail="Simulate a response to the pending command" />
          <div className="button-group"><button className="button green" disabled={busy || !state?.pending_controller_command} onClick={() => controller("ACK")}>ACK</button><button className="button red" disabled={busy || !state?.pending_controller_command} onClick={() => controller("NACK")}>NACK</button><button className="button quiet" disabled={busy || !state?.pending_controller_command} onClick={() => controller("OFFLINE")}>OFFLINE</button><button className="button quiet" disabled={busy || !state?.pending_controller_command} onClick={() => controller("DELAYED_ACK")}>DELAY</button></div>
        </div>
        <div className="stress"><div><b>Concurrent stress test</b><small>Fire four simultaneous telemetry events</small></div><button className="button secondary" disabled={busy || !id} onClick={stressTest}>RUN TEST ↗</button></div>
      </section>
    </div> : <section className="panel history-panel">
      <PanelHeading kicker="03 / IMMUTABLE RECORDS" title="Event history"><span className="record-count">{history.length} RECORDS</span></PanelHeading>
      <div className="filters">
        <label>EVENT TYPE<input value={filterEvent} onChange={(event) => setFilterEvent(event.target.value)} placeholder="Any event" /></label>
        <label>DIRECTION<select value={filterLane} onChange={(event) => setFilterLane(event.target.value)}><option value="">ALL DIRECTIONS</option>{LANES.map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>MODE<select value={filterMode} onChange={(event) => setFilterMode(event.target.value)}><option value="">ALL MODES</option>{["AUTOMATIC", "MANUAL", "EMERGENCY", "DEGRADED", "FAIL_SAFE"].map((item) => <option key={item}>{item}</option>)}</select></label>
      </div>
      <div className="table-scroll"><table><thead><tr><th>TIME</th><th>EVENT</th><th>DIRECTION</th><th>MODE</th><th>DETAIL</th></tr></thead><tbody>
        {history.map((item) => <tr key={item.id}><td>{new Date(item.timestamp).toLocaleString()}</td><td><b className="event-tag">{item.event_type}</b></td><td>{item.direction ?? "—"}</td><td>{item.mode ?? "—"}</td><td>{item.reason ?? "—"}</td></tr>)}
        {!history.length && <tr><td className="empty" colSpan={5}>No audit entries match these filters.</td></tr>}
      </tbody></table></div>
    </section>}

    <section className="create-junction">
      <div><small>JUNCTION MANAGEMENT</small><b>Add another junction</b><span>Create an independently operated intersection</span></div>
      <form onSubmit={createJunction}><input aria-label="New junction name" value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="e.g. Junction B" required /><button className="button secondary" disabled={busy}>CREATE JUNCTION +</button></form>
    </section>
    <footer><span>FACTORY TRAFFIC INTERLOCK</span><span>LOCAL SIMULATION / SQLITE PERSISTENCE</span></footer>
  </main>;
}

function Metric({ label, value, detail, accent = false }: { label: string; value: string; detail: string; accent?: boolean }) {
  return <article className="metric"><small>{label}</small><b className={accent ? "accent" : ""}>{accent && <i />}{value}</b><span>{detail}</span></article>;
}

function PanelHeading({ kicker, title, children }: { kicker: string; title: string; children?: React.ReactNode }) {
  return <div className="panel-heading"><div><small>{kicker}</small><h2>{title}</h2></div>{children}</div>;
}

function SectionTitle({ number, title, detail }: { number: string; title: string; detail: string }) {
  return <div className="section-title"><span>{number}</span><div><b>{title}</b><small>{detail}</small></div></div>;
}
