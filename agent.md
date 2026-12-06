Below are two separate files. Save them as `agent.md` and `frontend.md` in your repo root (or `/docs`).

---

# `agent.md` — Backend / Domain Engine Agent Brief

## 0. Mission

Implement the backend, domain engine, persistence, and controller simulation for a **Factory Floor Traffic & Bay Interlock System**.

The domain engine must be **framework-agnostic** (testable without HTTP), enforce all safety invariants, and persist state so it survives restarts. The frontend is handled separately in `frontend.md` — do not design UI here, but expose the APIs and real-time feed the frontend needs.

**Non-negotiables:**
- Safety invariants must be enforced in the domain layer, not only at the API boundary.
- No direct state writes from clients — intents/commands only.
- No blocking `sleep()` in HTTP handlers.
- Per-junction concurrency safety.
- Audit log is immutable and survives restarts.

---

## 1. Architecture

Enforce strict separation:

### Transport Layer
- REST API.
- Payload validation, clear error responses.
- MQTT is optional/bonus.
- No domain logic here — delegate to domain engine.

### Domain Engine
- Framework-agnostic state machine.
- Scheduling/scoring logic.
- Safety invariant checks.
- Transition sequencing.
- Manual/emergency arbitration.
- Fully testable without HTTP or DB (inject persistence port).
- No hardcoded Junction A — everything keyed by `junction_id`.

### Persistence Layer
- SQLite (fastest to ship) / PostgreSQL / MySQL.
- Must store: junction config, current mode, desired/actual states, transition phase + deadline, queues, controller status, audit log, processed event IDs, command history, pending controller commands.

### Controller Adapter
- Simulates PLC/signal controller.
- Sends desired state; waits for ACK / NACK / OFFLINE / delayed ACK.
- Only ACK updates `actual_state`.
- NACK / OFFLINE / timeout → `DEGRADED` / `FAIL_SAFE`.

---

## 2. Data Model

Suggested entities (name fields clearly; persistence format is your choice):

### `Junction`
- `id`, `name`
- `mode`: `AUTOMATIC | MANUAL | EMERGENCY | DEGRADED | FAIL_SAFE`
- `controller_status`: `ONLINE | OFFLINE | DEGRADED`
- `desired_state`, `actual_state`
- `transition_phase`: `NONE | GREEN | YELLOW | ALL_RED`
- `phase_ends_at`
- `version` / row-lock field

### `VehicleEvent`
- `event_id` (unique), `vehicle_id`, `vehicle_type`, `direction`, `sequence_no`, `timestamp`
- `status`: accepted / duplicate / rejected / stale

### `QueueItem`
- `junction_id`, `direction`, `vehicle_id`, `priority`, `enqueued_at`, `state`

### `AuditLog` (immutable, append-only)
- `event_type`, `junction_id`, `direction`, `mode`, `from_state`, `to_state`, `desired_state`, `actual_state`, `reason`, `payload`, `timestamp`

### `Command`
- Manual / emergency / return-to-auto.
- `status`, `expiry`, `source`.

### `ControllerCommand`
- `desired_state`, `issued_at`, `ack_status`, `timeout_at`, `response`.

Signal states: `RED`, `YELLOW`, `GREEN`. Transition phase `ALL_RED` is distinct from a signal state.

---

## 3. Hard Safety Invariants (enforce in domain layer)

1. **No conflicting greens** — `NORTH+SOUTH` and `EAST+WEST` must never be GREEN simultaneously.
2. **Mandatory clearance sequence** — `GREEN → YELLOW (5s) → ALL_RED (2s) → GREEN`. Direct `GREEN → GREEN` forbidden.
3. **No direct state writes** — clients submit intents/commands only.
4. **Desired vs actual state** — sending a command ≠ execution. Track separately. Divergence or timeout → `DEGRADED` / `FAIL_SAFE`.

Also enforce:
- Queue counts never go below 0.
- Deduplicate telemetry by `event_id`.
- Handle out-of-order `sequence_no` safely.
- No blocking `sleep()` in HTTP handlers.

---

## 4. Backend Feature Breakdown

### A. Telemetry Ingestion — `POST /api/telemetry/events`

Handle event types:
- `VEHICLE_ARRIVED`
- `VEHICLE_CLEARED`

Fields: `event_id`, `vehicle_id`, `vehicle_type`, `sequence_no`, `timestamp`, `direction`/junction context.

Requirements:
- Reject malformed payloads (`400`) with structured error body.
- Deduplicate by `event_id` → idempotent success on duplicate.
- Handle out-of-order `sequence_no` safely (document stale policy).
- Queue counts never below 0 on clear.
- Every accepted/rejected event appears in audit log.
- Persist processed `event_id`s.

### B. Deterministic Scheduling

Score candidate phases using **Queue Size + Vehicle Priority + Wait Time + Starvation Protection**.

Suggested formula (document your final one in README):

```text
score = 10 * queue_size
      + priority_weight
      + wait_seconds
      + starvation_bonus

priority_weight:
  EMERGENCY        = 1000
  TRUCK            = 100
  FORKLIFT         = 50
  EMPLOYEE_VEHICLE = 10

starvation_bonus = max(0, wait_seconds - 60) * 20
```

Pick highest-score direction/phase that is safe — but never violate clearance sequence or conflicting-green invariant.

Use **non-blocking timers** for phase transitions (worker/queue, not `sleep()` in request handlers).

### C. Emergency Preemption

On emergency arrival:
- Preempt automatic scheduling.
- Safely transition current green: `YELLOW → ALL_RED → GREEN` for emergency direction.
- Enter `EMERGENCY` mode.
- Log every transition.
- After emergency clears, return to safe automatic operation per documented policy.

### D. Manual Override Arbitration — `POST /api/junctions/:id/commands`

Support:
- `MANUAL_GREEN_REQUEST`
- `RETURN_TO_AUTOMATIC`

Document and enforce policy:
- **Conflicting operator commands:** safest wins; later conflicting command rejected (`409`) or queued only if safe.
- **Emergency during MANUAL mode:** emergency overrides manual; manual is canceled/suspended.
- **Manual override expiration:** TTL (e.g. 60s) → auto-return to `AUTOMATIC`.
- Manual requests must not bypass clearance sequence or conflicting-green invariant.

### E. Concurrency Strategy

Recommended:
- **Per-junction actor / serialized worker queue.**
- All events & commands for a junction processed one at a time.
- DB transaction + row version / optimistic lock as backup.
- Persist transition phase and `phase_ends_at`.
- No `sleep()` in HTTP handlers — use a scheduled worker.

Document the chosen strategy in README.

### F. Controller & Audit APIs

Required:
- `POST /api/controller/ack` — simulate ACK, NACK, OFFLINE, delayed ACK. Only ACK updates `actual_state`. NACK/OFFLINE/timeout → `DEGRADED`/`FAIL_SAFE`.
- `GET /api/junctions/:id/history` — filterable immutable audit log (event type, direction, mode).
- `POST /api/junctions` — create/configure a new junction dynamically (no hardcoded Junction A).

Recommended supporting endpoints:
- `GET /api/junctions`
- `GET /api/junctions/:id/state`
- Real-time feed for frontend (SSE or WebSocket preferred; polling acceptable fallback).

### G. Crash Recovery

Persist across restarts:
- Mode, desired/actual states, transition phase + deadline
- Queues, controller status
- Audit log, processed event IDs, pending commands, pending controller commands

On restart:
- Rehydrate state.
- If killed mid-transition → safe documented default: enter `ALL_RED` / `FAIL_SAFE`, log recovery, re-evaluate.
- Ignore stale controller ACKs unless they match a pending command.

Document this in README.

---

## 5. Mandatory README Sections

1. **Architecture & Concurrency Strategy** — domain separation, per-junction serialization/row locking, race-condition prevention.
2. **Scheduling & State Machine** — scoring formula, transition rules, invariants.
3. **Crash Recovery Protocol** — what's persisted, mid-transition crash handling, restart behavior.
4. **Assumptions / Questions / Requirement Issues** — direction field assumption, manual TTL, emergency return behavior, trade-offs.
5. **Implementation Status & Next Steps** — completed / partial / not implemented / next.
6. **AI / Tool Usage** — which tools, for what.

---

## 6. API Collection / Docs

Ship a Postman/Thunder collection or OpenAPI spec covering every endpoint, including:
- Sample payloads for telemetry, commands, controller ACK variants.
- Error responses (malformed, duplicate, conflict, degraded).
- At least one full demo flow: arrivals → transition → emergency → manual → return-to-auto.

---

## 7. Test / Demo Scenarios

At minimum, verify and document:

1. Duplicate `event_id` → idempotent, no double queue increment.
2. `VEHICLE_CLEARED` on empty queue → stays at 0.
3. Conflicting greens attempted → rejected or forced through clearance.
4. Manual green during green → `YELLOW → ALL_RED → GREEN` only.
5. Emergency during manual → emergency preempts safely.
6. Controller NACK / OFFLINE / timeout → `DEGRADED` / `FAIL_SAFE`.
7. Restart mid-transition → recovers to safe state, logs it.
8. Concurrent stress burst → no corrupted state.
9. Create Junction B via API → operates independently.
10. Audit filters by event type / direction / mode.

---

## 8. Execution Order (backend focus)

1. Scaffold backend, DB schema, junction model, health endpoints.
2. Domain state machine + safety invariants + transition sequencing.
3. Telemetry ingestion + idempotency + queues + scheduling formula.
4. Manual/emergency commands + controller ACK/NACK/OFFLINE + audit log.
5. Persistence + crash recovery path.
6. Real-time feed for frontend (SSE/WebSocket or polling endpoint).
7. Tests / demo script for section 7 scenarios.
8. README + API collection.

**Prioritization if time runs short:**
- Safety invariants, state machine, idempotency, per-junction concurrency, desired vs actual, audit log.
- Then manual/emergency arbitration, controller simulation, crash recovery, junction creation.
- Optional/bonus: MQTT, auth, advanced tests.

---

## 9. Boundaries

- Do **not** build UI components here — see `frontend.md`.
- Do expose the APIs and real-time feed the frontend needs.
- Do not hardcode Junction A anywhere in domain or API.
- Never let a client write raw signal states.

---
