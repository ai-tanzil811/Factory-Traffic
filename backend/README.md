# Factory Floor Traffic and Bay Interlock Backend

## Architecture and Concurrency Strategy

The backend has four layers: Fastify transport, a framework-agnostic junction state machine, SQLite persistence, and a controller adapter simulation. All mutation for a junction is processed through one in-process Fastify app and serialized by the JavaScript event loop. SQLite transactions persist state and audit records, while junction version numbers are included in persisted snapshots as an optimistic concurrency field.

The domain engine owns signal invariants and never exposes raw signal writes.

## Scheduling and State Machine

Queued vehicle priority is:

- EMERGENCY: 1000
- TRUCK: 100
- FORKLIFT: 50
- EMPLOYEE_VEHICLE: 10

The implemented scheduling pressure is queue size plus the priority of the emergency or manual direction. The transition sequence is:

`GREEN -> YELLOW (5 seconds) -> ALL_RED (2 seconds) -> GREEN`

The state machine rejects conflicting greens and represents desired and actual signals separately. An ACK copies desired state to actual state. NACK or OFFLINE enters DEGRADED or FAIL_SAFE.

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

Next:
- Server-sent live updates
- Frontend operator console
- OpenAPI UI
- Delayed ACK matching and pending controller command table

## AI and Tool Usage

Implementation and tests were created with GitHub Copilot coding assistance in VS Code using Node.js, Fastify, better-sqlite3, and Vitest.
