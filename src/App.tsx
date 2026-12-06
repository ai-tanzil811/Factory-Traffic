import { useMemo, useState } from "react";

type Direction = "North" | "East" | "South" | "West";
type Signal = "Green" | "Yellow" | "Red";
type View = "Live console" | "Audit history" | "Junctions";

const directions: { name: Direction; short: string; queue: number; desired: Signal; actual: Signal }[] = [
  { name: "North", short: "N", queue: 8, desired: "Green", actual: "Green" },
  { name: "East", short: "E", queue: 14, desired: "Red", actual: "Red" },
  { name: "South", short: "S", queue: 5, desired: "Green", actual: "Green" },
  { name: "West", short: "W", queue: 11, desired: "Red", actual: "Red" },
];

const auditRows = [
  { time: "14:32:18.492", event: "Signal transition", direction: "North / South", mode: "Automatic", change: "ALL_RED → GREEN", reason: "Minimum clearance elapsed" },
  { time: "14:32:12.108", event: "Vehicle arrived", direction: "East", mode: "Automatic", change: "Queue 13 → 14", reason: "Sensor event: passenger" },
  { time: "14:31:58.772", event: "Controller ACK", direction: "—", mode: "Automatic", change: "Pending → Applied", reason: "Sequence 9,481 confirmed" },
  { time: "14:31:57.331", event: "Signal request", direction: "North / South", mode: "Automatic", change: "RED → GREEN", reason: "Adaptive cycle allocation" },
  { time: "14:31:42.065", event: "Vehicle cleared", direction: "West", mode: "Automatic", change: "Queue 12 → 11", reason: "Exit sensor event" },
  { time: "14:31:29.014", event: "Phase transition", direction: "East / West", mode: "Automatic", change: "YELLOW → ALL_RED", reason: "Safety clearance initiated" },
];

const icons: Record<string, React.ReactNode> = {
  live: <><path d="M4 12a8 8 0 0 1 8-8m0 16a8 8 0 0 0 8-8"/><circle cx="12" cy="12" r="3"/></>,
  history: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></>,
  junction: <><path d="M4 4v16M20 4v16M4 9h16M4 15h16"/><path d="m9 6 3-3 3 3M9 18l3 3 3-3"/></>,
  car: <><path d="m5 11 1.5-4h11l1.5 4M3 13a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5h-2v2h-3v-2H8v2H5v-2H3Z"/><circle cx="7" cy="14.5" r=".5"/><circle cx="17" cy="14.5" r=".5"/></>,
  check: <path d="m5 12 4 4L19 6"/>,
  chevron: <path d="m9 18 6-6-6-6"/>,
  plus: <path d="M12 5v14M5 12h14"/>,
  bolt: <path d="m13 2-9 12h7l-1 8 9-12h-7Z"/>,
  shield: <path d="M12 3 5 6v5c0 4.7 2.8 8 7 10 4.2-2 7-5.3 7-10V6Z"/>,
  radio: <><circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 4.9a10 10 0 0 1 0 14.2"/></>,
  filter: <path d="M4 6h16M7 12h10M10 18h4"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
};

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}

function SignalLight({ color, active = true }: { color: Signal; active?: boolean }) {
  return <span className={`signal-dot signal-${color.toLowerCase()} ${active ? "active" : ""}`} />;
}

function DirectionStatus({ item }: { item: typeof directions[number] }) {
  return (
    <div className={`direction-status direction-${item.short.toLowerCase()}`}>
      <div className="direction-heading">
        <span className="direction-key">{item.short}</span>
        <div><strong>{item.name}</strong><span>{item.queue} vehicles</span></div>
      </div>
      <div className="signal-comparison">
        <div><span className="signal-label"><i className="solid-key" />Actual</span><span className="signal-value"><SignalLight color={item.actual} />{item.actual}</span></div>
        <div><span className="signal-label"><i className="outline-key" />Desired</span><span className="signal-value desired"><SignalLight color={item.desired} />{item.desired}</span></div>
      </div>
    </div>
  );
}

function Intersection() {
  const [direction, setDirection] = useState<"Native" | "Evolved" | "Provocation">("Evolved");
  const notes = {
    Native: "Removed ornamental framing; the familiar plan view now reads as one instrument with quieter supporting telemetry.",
    Evolved: "Replaced four floating cards with a directional ledger. Queue pressure and signal agreement scan in one vertical pass.",
    Provocation: "Turns the junction into a safety proof: agreement is the focal point, while traffic load becomes a peripheral signal.",
  };
  return (
    <div className="intersection-wrap">
      <div className="direction-switcher" aria-label="Intersection design direction">
        <span>Display study</span>
        {(["Native", "Evolved", "Provocation"] as const).map((item) => (
          <button key={item} className={direction === item ? "active" : ""} onClick={() => setDirection(item)}>{item}</button>
        ))}
      </div>
      {direction === "Native" && (
        <div className="exploration-stage native-stage">
          <div className="intersection">
            <div className="road road-vertical" />
            <div className="road road-horizontal" />
            <div className="road-center"><span>Phase 03</span><strong>18</strong><small>seconds remaining</small></div>
            <div className="lane-mark v1" /><div className="lane-mark v2" />
            <div className="lane-mark h1" /><div className="lane-mark h2" />
            <span className="compass north">N</span><span className="compass east">E</span>
            <span className="compass south">S</span><span className="compass west">W</span>
            <div className="road-signal sig-n"><SignalLight color="Green" /><SignalLight color="Red" active={false} /></div>
            <div className="road-signal sig-s"><SignalLight color="Green" /><SignalLight color="Red" active={false} /></div>
            <div className="road-signal sig-e"><SignalLight color="Green" active={false} /><SignalLight color="Red" /></div>
            <div className="road-signal sig-w"><SignalLight color="Green" active={false} /><SignalLight color="Red" /></div>
          </div>
          {directions.map((item) => <DirectionStatus key={item.name} item={item} />)}
        </div>
      )}
      {direction === "Evolved" && (
        <div className="exploration-stage evolved-stage">
          <div className="movement-ledger">
            <div className="ledger-head"><span>Approach</span><span>Queue</span><span>Signal proof</span></div>
            {directions.map((item) => (
              <div className={`movement-row ${item.actual === "Green" ? "moving" : ""}`} key={item.name}>
                <span className="approach"><i>{item.short}</i><strong>{item.name}</strong></span>
                <span className="queue-bar"><i style={{ width: `${Math.max(18, item.queue * 5)}%` }} /><b>{item.queue}</b></span>
                <span className="proof"><span><SignalLight color={item.actual} />A</span><em /><span><SignalLight color={item.desired} />D</span></span>
              </div>
            ))}
          </div>
          <div className="phase-spine">
            <div className="spine-heading"><span>Live phase</span><strong>N ↕ S</strong></div>
            <div className="countdown-orbit"><span>Clear in</span><strong>18</strong><small>seconds</small></div>
            <div className="phase-sequence"><span className="complete">All red <i /></span><span className="current">Green <i /></span><span>Yellow <i /></span><span>All red <i /></span></div>
            <div className="agreement-stamp"><Icon name="check" size={14} /><span><strong>4 of 4 confirmed</strong><small>Actual matches desired</small></span></div>
          </div>
        </div>
      )}
      {direction === "Provocation" && (
        <div className="exploration-stage provocation-stage">
          <div className="provocation-grid" />
          {directions.map((item) => (
            <div className={`axis-node axis-${item.short.toLowerCase()}`} key={item.name}>
              <span>{item.short}</span><strong>{item.queue}</strong><small>queued</small><i className={item.actual.toLowerCase()} />
            </div>
          ))}
          <div className="safety-core">
            <span className="core-kicker"><Icon name="shield" size={15} />Signal proof</span>
            <strong>TRUE</strong><div><span>Actual</span><i /><span>Desired</span></div><small>4 directions agree</small>
          </div>
          <div className="time-rail"><span>Phase 03 · Green N/S</span><div><i /></div><strong className="mono">00:18</strong></div>
        </div>
      )}
      <div className="creative-note"><strong>{direction}</strong><span>{notes[direction]}</span></div>
    </div>
  );
}

function AuditTable({ compact = false }: { compact?: boolean }) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => auditRows.filter((row) => Object.values(row).join(" ").toLowerCase().includes(query.toLowerCase())), [query]);
  return (
    <div className={compact ? "compact-audit" : "audit-page"}>
      {!compact && (
        <div className="filter-bar">
          <label className="search-field"><Icon name="filter" size={16} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter events, directions, reasons…" /></label>
          <select aria-label="Event type"><option>All event types</option><option>Signal transition</option><option>Vehicle event</option><option>Controller response</option></select>
          <select aria-label="Direction"><option>All directions</option><option>North</option><option>East</option><option>South</option><option>West</option></select>
          <select aria-label="Mode"><option>All modes</option><option>Automatic</option><option>Manual</option><option>Emergency</option></select>
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead><tr><th>Timestamp</th><th>Event</th><th>Direction</th><th>Mode</th><th>From / to state</th><th>Reason</th></tr></thead>
          <tbody>
            {(compact ? auditRows.slice(0, 4) : visible).map((row) => (
              <tr key={row.time}><td className="mono">{row.time}</td><td><span className="event-dot" />{row.event}</td><td>{row.direction}</td><td><span className="table-mode">{row.mode}</span></td><td className="mono change">{row.change}</td><td className="muted-cell">{row.reason}</td></tr>
            ))}
          </tbody>
        </table>
        {!compact && visible.length === 0 && <div className="empty-state">No events match these filters.<span>Try clearing one or more filters.</span></div>}
      </div>
    </div>
  );
}

function ControlPanel({ onNotice }: { onNotice: (message: string) => void }) {
  const [direction, setDirection] = useState("East");
  const [vehicle, setVehicle] = useState("Passenger");
  const [stress, setStress] = useState(false);
  const [controller, setController] = useState("ACK");
  const runStress = () => {
    setStress(true);
    onNotice("Stress test started — 5 events queued for safe sequencing");
    window.setTimeout(() => setStress(false), 2600);
  };
  return (
    <aside className="control-panel">
      <div className="panel-heading"><div><span className="eyebrow">Operator controls</span><h2>Command centre</h2></div><span className="safety-lock"><Icon name="shield" size={15} /> Safety lock active</span></div>
      <section className="control-section">
        <div className="section-title"><span>Vehicle simulation</span><small>Sensor events</small></div>
        <div className="field-grid">
          <label>Direction<select value={direction} onChange={(e) => setDirection(e.target.value)}>{directions.map((d) => <option key={d.name}>{d.name}</option>)}</select></label>
          <label>Vehicle type<select value={vehicle} onChange={(e) => setVehicle(e.target.value)}><option>Passenger</option><option>Truck</option><option>Bus</option><option>Emergency</option></select></label>
        </div>
        <div className="button-row"><button className="btn primary" onClick={() => onNotice(`${vehicle} arrival sent to ${direction}`)}><Icon name="plus" size={16} />Trigger arrival</button><button className="btn secondary" onClick={() => onNotice(`Clearance event sent to ${direction}`)}><Icon name="check" size={16} />Vehicle cleared</button></div>
        <button className="btn emergency" onClick={() => onNotice(`Emergency preemption requested for ${direction}`)}><Icon name="bolt" size={16} />Trigger emergency vehicle</button>
      </section>
      <section className="control-section">
        <div className="section-title"><span>Manual override</span><small>Intent only</small></div>
        <button className="manual-request" onClick={() => onNotice(`Manual green request sent for ${direction}`)}><span><i />Request green · {direction}</span><Icon name="chevron" size={16} /></button>
        <button className="text-action" disabled title="Available only while manual mode is active">Return to automatic <span>Manual mode is not active</span></button>
      </section>
      <section className="control-section">
        <div className="section-title"><span>Controller response</span><small>Simulation</small></div>
        <div className="segmented">{["ACK", "NACK", "Offline", "Delayed"].map((item) => <button key={item} className={controller === item ? "selected" : ""} onClick={() => setController(item)}>{item}</button>)}</div>
      </section>
      <section className="stress-section">
        <div className="stress-copy"><span><Icon name="bolt" size={16} />Concurrent stress test</span><p>Fire five competing intents to verify safe sequencing.</p></div>
        <button className="btn stress" disabled={stress} onClick={runStress}>{stress ? <><span className="spinner" />Running sequence…</> : "Run stress test"}</button>
        {stress && <div className="stress-feed"><span className="done">Truck · East</span><span className="done">Emergency · North</span><span className="active-event">Manual green · West</span><span>Clearance · South</span></div>}
      </section>
    </aside>
  );
}

function LiveView({ onNotice }: { onNotice: (message: string) => void }) {
  return (
    <>
      <div className="live-grid">
        <main className="junction-panel">
          <div className="panel-heading junction-title"><div><span className="eyebrow">Live junction state</span><h1>Central Avenue & 8th Street</h1></div><div className="phase-status"><span><i />Green phase</span><strong>North / South</strong></div></div>
          <Intersection />
          <div className="telemetry-strip">
            <div><span>Total queue</span><strong>38 <small>vehicles</small></strong></div>
            <div><span>Cycle progress</span><strong>01:42 <small>of 02:30</small></strong></div>
            <div><span>Last controller ACK</span><strong>0.8s <small>ago</small></strong></div>
            <div><span>Signal agreement</span><strong className="healthy"><Icon name="check" size={17} /> 4 / 4</strong></div>
          </div>
        </main>
        <ControlPanel onNotice={onNotice} />
      </div>
      <section className="recent-section">
        <div className="recent-heading"><div><span className="eyebrow">System activity</span><h2>Recent events</h2></div><button className="link-button">View full audit <Icon name="chevron" size={14} /></button></div>
        <AuditTable compact />
      </section>
    </>
  );
}

function JunctionsView({ onSelect }: { onSelect: (name: string) => void }) {
  const [showForm, setShowForm] = useState(false);
  return (
    <div className="management-page">
      <div className="page-intro"><div><span className="eyebrow">Network configuration</span><h1>Junction management</h1><p>Switch between connected controllers or provision a new junction.</p></div><button className="btn primary" onClick={() => setShowForm(true)}><Icon name="plus" size={16} />Create junction</button></div>
      <div className="junction-list">
        {[["Junction A", "Central Avenue & 8th Street", "Online", "38", "Automatic"], ["Junction B", "Harbour Road & King Street", "Online", "12", "Automatic"], ["Junction C", "Park Lane & Oak Boulevard", "Degraded", "—", "Fail-safe"]].map((j, index) => (
          <button key={j[0]} className="junction-row" onClick={() => onSelect(j[0])}>
            <span className="junction-letter">{String.fromCharCode(65 + index)}</span><span className="junction-name"><strong>{j[0]}</strong><small>{j[1]}</small></span>
            <span className={`status-text ${j[2].toLowerCase()}`}><i />{j[2]}</span><span><small>Queue</small><strong>{j[3]}</strong></span><span><small>Mode</small><strong>{j[4]}</strong></span><Icon name="chevron" size={18} />
          </button>
        ))}
      </div>
      {showForm && <div className="modal-backdrop" onMouseDown={() => setShowForm(false)}><form className="create-modal" onMouseDown={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); setShowForm(false); onSelect("New junction"); }}><div className="modal-title"><div><span className="eyebrow">Network configuration</span><h2>Create junction</h2></div><button type="button" onClick={() => setShowForm(false)} aria-label="Close"><Icon name="close" /></button></div><label>Junction name<input required placeholder="e.g. Junction D" /></label><label>Intersection label<input required placeholder="e.g. Market Street & 4th Avenue" /></label><label>Controller profile<select><option>Standard four-way</option><option>Four-way with turn phases</option><option>Custom controller</option></select></label><div className="modal-actions"><button type="button" className="btn secondary" onClick={() => setShowForm(false)}>Cancel</button><button className="btn primary">Create junction</button></div></form></div>}
    </div>
  );
}

export default function App() {
  const [view, setView] = useState<View>("Live console");
  const [junction, setJunction] = useState("Junction A");
  const [notice, setNotice] = useState("");
  const notify = (message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(""), 3500);
  };
  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand"><span className="brand-mark"><i /><i /><i /></span><div><strong>Flowguard</strong><span>Operator console</span></div></div>
        <nav>{(["Live console", "Audit history", "Junctions"] as View[]).map((item, i) => <button key={item} className={view === item ? "active" : ""} onClick={() => setView(item)}><Icon name={["live", "history", "junction"][i]} size={17} />{item}</button>)}</nav>
        <div className="top-status"><span className="feed-health"><Icon name="radio" size={16} /><i /> Live feed</span><button className="junction-select" onClick={() => setView("Junctions")}><span><small>Active junction</small><strong>{junction}</strong></span><Icon name="chevron" size={15} /></button></div>
      </header>
      <div className="safety-bar">
        <div className="mode-block"><span>Operating mode</span><strong><i />Automatic</strong></div>
        <div className="safety-metric"><span>Controller</span><strong className="online"><i />Online</strong></div>
        <div className="safety-metric"><span>Transition phase</span><strong>Green · N/S</strong></div>
        <div className="safety-metric"><span>Remaining</span><strong className="mono">00:18</strong></div>
        <div className="safe-message"><Icon name="shield" size={16} /><span><strong>Signals in agreement</strong>Desired and actual state confirmed</span></div>
      </div>
      <div className="content">
        {view === "Live console" && <LiveView onNotice={notify} />}
        {view === "Audit history" && <div className="history-view"><div className="page-intro"><div><span className="eyebrow">Operational record</span><h1>Audit & event history</h1><p>Controller decisions, operator intents, and state transitions.</p></div><span className="record-count">6,284 events · Last 24 hours</span></div><AuditTable /></div>}
        {view === "Junctions" && <JunctionsView onSelect={(name) => { setJunction(name); setView("Live console"); notify(`${name} selected`); }} />}
      </div>
      {notice && <div className="toast"><span><Icon name="check" size={16} /></span><div><strong>Command accepted</strong><small>{notice}</small></div><button onClick={() => setNotice("")}><Icon name="close" size={15} /></button></div>}
    </div>
  );
}
