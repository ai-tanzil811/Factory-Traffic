Below is a complete breakdown of the assessment into an implementation plan, requirements map, and delivery checklist.

## 1. Assessment Goal

Build a **Factory Floor Traffic & Bay Interlock System** with:

- A **framework-agnostic domain engine** enforcing safety rules.
- A **REST API** for telemetry, commands, controller simulation, audit history, and junction management.
- **Persistent state** across restarts.
- A **React/Next/Vue operator console** showing live junction state and allowing simulation/control.
- A **README.md** documenting architecture, concurrency, scheduling, crash recovery, assumptions, status, and AI usage.
- Submission includes **source code + README + API collection/docs**.

Primary evaluation focus: **event-driven backend, concurrency, fault tolerance, safety invariants**.  
Secondary focus: **functional operational dashboard**.

Partial submissions are accepted, so prioritize a correct safety core over broad but shallow features.

---

## 2. Deliverables Checklist

| Deliverable | Must include |
|---|---|
| Source code | Backend + frontend + DB schema/migrations |
| README.md | All 6 mandatory sections |
| API docs/collection | Postman/Thunder/OpenAPI or equivalent |
| Working demo | Junction state, telemetry, manual override, controller ACK/NACK/OFFLINE, audit log, stress test |
| Persistence | Junction state, queues, mode, audit log survive restart |
| Tests or documented test cases | At minimum safety invariant and idempotency checks |

---

## 3. Architecture Breakdown

Use clear separation:

### Transport Layer
- REST API endpoints.
- Optional MQTT bonus.
- Validate payloads, authenticate if time permits, return clear errors.

### Domain Engine
- Framework-agnostic state machine.
- Scheduling/scoring logic.
- Safety invariant checks.
- Transition sequencing.
- Manual/emergency arbitration.
- Testable without HTTP or browser.

### Persistence Layer
- SQLite/PostgreSQL/MySQL.
- Store junction config, current mode, desired/actual states, transition phase, queues, controller status, audit log, processed event IDs, command history.

### Controller Adapter
- Simulates PLC/signal controller.
- Sends desired state, waits for ACK/NACK/OFFLINE/delayed ACK.
- Updates actual state only on valid ACK.
- Timeout leads to `DEGRADED` / `FAIL_SAFE`.

### Frontend
- Operator console.
- Live intersection view.
- Control/simulation panel.
- Audit filtering.
- Junction switching/creation.
- Loading, disabled, optimistic, and error states.

**Important:** Do not hardcode Junction A. Everything should be keyed by `junction_id`, with Junction B–D creatable dynamically.

---

## 4. Core Data Model

Suggested entities:

- `Junction`
  - id, name, mode, controller_status
  - desired_state, actual_state
  - transition_phase, phase_ends_at
  - version/row lock field
- `VehicleEvent`
  - event_id unique, vehicle_id, vehicle_type, direction, sequence_no, timestamp, processed status
- `QueueItem`
  - junction_id, direction, vehicle_id, priority, enqueued_at, state
- `AuditLog`
  - immutable entries: event type, direction, mode, from/to state, desired/actual, reason, payload, timestamp
- `Command`
  - manual/emergency/return-to-auto commands, status, expiry, operator/source
- `ControllerCommand`
  - desired state, issued time, ACK status, timeout, response

Modes: `AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`, `FAIL_SAFE`.  
Signal states: `RED`, `YELLOW`, `GREEN`, plus `ALL_RED` transition phase.

---

## 5. Hard Safety Invariants

Must enforce in domain engine, not only UI/API:

1. **No conflicting greens**
   - NORTH + SOUTH and EAST + WEST must never be GREEN simultaneously.

2. **Mandatory clearance sequence**
   - `GREEN → YELLOW (5s) → ALL_RED (2s) → GREEN`
   - Direct `GREEN → GREEN` forbidden.

3. **No direct state writes**
   - Clients submit intents/commands, never raw signal states.

4. **Desired vs actual state**
   - Sending a command does not mean execution.
   - Track `desired_state` and `actual_state`.
   - Divergence or timeout → `DEGRADED` / `FAIL_SAFE`.

Also enforce:
- Queue counts never below 0.
- Deduplicate telemetry by `event_id`.
- Handle out-of-order `sequence_no` safely.
- No blocking `sleep()` in HTTP handlers.
- Per-junction serialized processing to prevent race conditions.

---

## 6. Backend Feature Breakdown

### A. Telemetry Ingestion

`POST /api/telemetry/events`

Handle:
- `VEHICLE_ARRIVED`
- `VEHICLE_CLEARED`

Payload fields:
- `event_id`
- `vehicle_id`
- `vehicle_type`: `EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE`
- `sequence_no`
- `timestamp`
- `direction` / junction context as needed

Required behavior:
- Reject malformed payloads with `400`.
- Deduplicate by `event_id`, return idempotent success for duplicates.
- Handle out-of-order `sequence_no` safely.
- Do not let queues go below zero on clear.
- Log every accepted/rejected event for audit.

### B. Scheduling

Score phases using:
- Queue size
- Vehicle priority
- Wait time
- Starvation protection

Document formula, e.g.:

```text
score = 10 * queue_size
      + priority_weight
      + wait_seconds
      + starvation_bonus

priority_weight:
EMERGENCY = 1000
TRUCK = 100
FORKLIFT = 50
EMPLOYEE_VEHICLE = 10

starvation_bonus = max(0, wait_seconds - 60) * 20
```

Choose highest-score safe direction/phase, but never violate clearance sequence.

### C. Emergency Preemption

Emergency vehicle arrival should:
- Preempt automatic scheduling.
- Safely transition current green to `YELLOW → ALL_RED → GREEN` for emergency direction.
- Enter `EMERGENCY` mode.
- Log all transitions.
- After emergency clears, return to safe automatic operation or documented fallback.

### D. Manual Override Arbitration

`POST /api/junctions/:id/commands`

Support:
- `MANUAL_GREEN_REQUEST`
- `RETURN_TO_AUTOMATIC`

Document policy:
- Conflicting operator commands: safest option wins; later conflicting command rejected with `409` or queued only if safe.
- Emergency during manual mode: emergency overrides manual; manual is canceled/suspended.
- Manual override expiration: TTL, e.g. 60s, then auto-return to `AUTOMATIC`.
- Manual request cannot bypass clearance sequence or conflicting-green invariant.

### E. Concurrency Strategy

Recommended:
- Per-junction actor/queue/serialized worker.
- All events/commands for a junction processed one at a time.
- DB transaction + row version / optimistic lock as backup.
- Persist transition phase and `phase_ends_at`.
- Use non-blocking timers/workers; never `sleep()` inside request handlers.

### F. Controller & Audit APIs

Required:
- `POST /api/controller/ack`
  - Simulate ACK, NACK, OFFLINE, delayed ACK.
  - Only ACK updates actual state.
  - NACK/OFFLINE/timeout → `DEGRADED` / `FAIL_SAFE`.
- `GET /api/junctions/:id/history`
  - Filter by event type, direction, mode.
  - Immutable audit log.
- `POST /api/junctions`
  - Create/configure new junction dynamically.

Useful supporting endpoints:
- `GET /api/junctions`
- `GET /api/junctions/:id/state`
- Optional SSE/WebSocket endpoint for live UI.

### G. Crash Recovery

Persist:
- Current mode
- Desired/actual states
- Transition phase and deadline
- Queues
- Controller status
- Audit log
- Processed event IDs
- Pending commands

On restart:
- Rehydrate state.
- If killed mid-transition, safest documented behavior: enter `ALL_RED` / `FAIL_SAFE`, log recovery, then re-evaluate.
- Ignore stale controller ACKs unless they match a pending command.
- Document this in README.

---

## 7. Frontend Plan

Build an Operator Console with:

### 1. Live Intersection View
- Visual intersection.
- Desired vs actual signals.
- Queue counts by direction.
- Active mode: `AUTOMATIC`, `MANUAL`, `EMERGENCY`, `DEGRADED`, `FAIL_SAFE`.
- Controller status.
- Real-time updates via polling/SSE/WebSocket.

### 2. Operator Control & Simulation Panel
- Trigger vehicle arrival/clearance.
- Trigger emergency vehicle.
- Manual override.
- Controller ACK/NACK/OFFLINE.
- **1-click Concurrent Stress Test** firing 4–5 rapid events: truck + emergency + manual override, etc.
- Show loading, disabled buttons during transitions, optimistic states, error banners.

### 3. Filterable Audit & Event History
- Display backend audit log.
- Filter by event type, direction, mode.

### 4. Junction Management
- Switch junctions.
- Create new junction, e.g. Junction B.
- Graceful backend-offline and rejected-command errors.

---

## 8. Mandatory README Sections

1. **Architecture & Concurrency Strategy**
   - Domain separation.
   - Per-junction serialization/row locking.
   - Race-condition prevention.

2. **Scheduling & State Machine**
   - Scoring formula.
   - Transition rules.
   - Safety invariants.

3. **Crash Recovery Protocol**
   - What is persisted.
   - Mid-transition crash handling.
   - Restart behavior.

4. **Assumptions / Questions / Requirement Issues**
   - Direction field assumption.
   - Manual TTL.
   - Emergency return behavior.
   - Trade-offs made.

5. **Implementation Status & Next Steps**
   - Completed.
   - Partial.
   - Not implemented.
   - What you would build next.

6. **AI / Tool Usage**
   - Tools used and for what.

---

## 9. Suggested 5–6 Hour Execution Timeline

| Time | Task |
|---|---|
| 0:00–0:30 | Scaffold backend/frontend, DB schema, junction model, basic health endpoints |
| 0:30–1:30 | Domain state machine, safety invariants, transition sequence |
| 1:30–2:30 | Telemetry ingestion, idempotency, queues, scheduling formula |
| 2:30–3:15 | Manual/emergency commands, controller ACK/NACK/OFFLINE, audit log |
| 3:15–4:15 | Frontend live view, control panel, audit filters, stress button |
| 4:15–5:00 | Persistence/crash recovery, error handling, tests/demo script |
| 5:00–5:45 | README, API collection, polish, record known gaps |

If time is short: finish backend safety core and a basic UI before optional MQTT, advanced styling, or full test coverage.

---

## 10. Test / Demo Scenarios

Prepare these demo cases:

1. Duplicate telemetry `event_id` → idempotent, no double queue increment.
2. `VEHICLE_CLEARED` on empty queue → stays at 0.
3. Conflicting greens attempted → rejected or forced through clearance.
4. Manual green request during green → goes through YELLOW → ALL_RED → GREEN.
5. Emergency during manual mode → emergency preempts safely.
6. Controller NACK/OFFLINE/timeout → `DEGRADED`/`FAIL_SAFE`.
7. Restart mid-transition → recovers to safe state and logs it.
8. Concurrent stress test → no corrupted state.
9. Create Junction B → UI switches and operates independently.
10. Audit filters by event type/direction/mode.

---

## 11. Prioritization / Partial Submission Strategy

**Highest priority:**
- Safety invariants
- State machine
- Telemetry idempotency
- Per-junction concurrency
- Desired vs actual state
- Audit log
- Basic UI showing state

**Medium priority:**
- Manual/emergency arbitration
- Controller ACK/NACK/OFFLINE
- Crash recovery
- Audit filters
- Junction creation

**Bonus/lower priority:**
- MQTT
- WebSocket/SSE if polling is enough
- Full authentication
- Extensive automated tests
- Advanced UI polish

Document anything unfinished in README under “Implementation Status & Next Steps.”

---

## 12. Key Risks / Assumptions to Document

- Telemetry direction field is assumed even though not explicitly listed.
- Manual override TTL value is chosen, e.g. 60s.
- Emergency overrides manual; manual must be reissued afterward.
- Mid-transition crash recovery defaults to `ALL_RED`/`FAIL_SAFE` for safety.
- Delayed/stale controller ACKs are ignored unless matching pending command.
- Out-of-order `sequence_no` policy: accept only safe newer events or log/ignore stale ones.
- Queue counts are derived from active vehicle state, not raw increments.

This plan maps directly to the assessment’s backend safety core, API requirements, frontend scope, README requirements, and 5–6 hour time limit.