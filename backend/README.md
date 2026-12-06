# Factory Floor Traffic and Bay Interlock Backend

## Architecture and Concurrency Strategy

The backend has four layers: Fastify transport, a framework-agnostic junction state machine, SQLite persistence, and a controller adapter simulation. All mutation for a junction is processed through one in-process Fastify app and serialized by the JavaScript event loop. SQLite transactions persist state and audit records, while junction version numbers are included in persisted snapshots as an optimistic concurrency field.

The domain engine owns signal invariants and never exposes raw signal writes.

## Scheduling and State Machine

Candidate axes are scored using queue size, vehicle priority, wait time, and starvation protection:

`score = 10 * queue_size + priority + wait_seconds + max(0, wait_seconds - 60) * 20`

Priority weights are:

- EMERGENCY: 1000
- TRUCK: 100
- FORKLIFT: 50
- EMPLOYEE_VEHICLE: 10

The scheduler selects the highest scoring axis when automatic mode is active. The transition sequence is:

`GREEN -> YELLOW (5 seconds) -> ALL_RED (2 seconds) -> GREEN`

The state machine rejects conflicting greens and represents desired and actual signals separately. Each controller command has a unique ID; only an ACK matching the current pending command copies its desired state to actual state. NACK, OFFLINE, or a 30-second timeout enters DEGRADED or FAIL_SAFE and requests all-red. Transition timers begin after the controller ACKs each phase.

## Crash Recovery Protocol

SQLite persists junction snapshots, queues, processed event IDs, controller status, and the immutable audit log. On restart, interrupted transitions are restored to `ALL_RED` and `FAIL_SAFE`, and a crash-recovery audit entry is written. Stale controller responses are not applied unless they match an active junction; DELAYED_ACK does not change actual state.

## Assumptions and Requirement Issues

- Directions are NORTH, SOUTH, EAST, and WEST.
- Manual override expires after 60 seconds.
- Emergency preemption supersedes manual mode.
- Out-of-order telemetry is accepted only if its sequence number is equal to or newer than the last processed number for the direction; lower sequences are logged as stale.
- The in-process timer is sufficient for this assessment; horizontal multi-process scaling would require a shared worker/lease.

## Implementation Status

Completed:
- Dynamic junction creation and state retrieval
- Telemetry idempotency and stale-sequence handling
- Queue clearing without negative counts
- Yellow/all-red/green state sequencing
- Manual and emergency mode arbitration
- Controller ACK/NACK/OFFLINE simulation
- SQLite persistence and audit filtering
- Crash recovery to ALL_RED/FAIL_SAFE
- Domain and API tests

Partial / next:
- The operator UI polls every two seconds; SSE is not implemented.
- Delayed ACK remains pending and can be acknowledged later from the UI.
- No OpenAPI UI is bundled; use `openapi.yaml` with Swagger Editor.

## AI and Tool Usage

Implementation and tests were created with GitHub Copilot coding assistance in VS Code using Node.js, Fastify, better-sqlite3, and Vitest.
