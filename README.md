# Factory Traffic — Project Description & Developer Onboarding

> **Safety Notice:** Factory Traffic is a **simulation-only** operator console and traffic interlock engine for a four-way factory junction. There is no physical PLC or hardware controller integration. It is not certified for operating real traffic, machinery, or safety-critical equipment.

---

## 1. Project Overview

**Factory Traffic** is an event-driven **Factory Floor Traffic & Bay Interlock System** designed around strict safety invariants, deterministic state transitions, per-junction concurrency control, and fault tolerance.

Instead of allowing clients or operators to directly mutate signal lights, all telemetry and commands pass through a framework-agnostic **Domain Engine** that enforces clearance sequences (`GREEN → YELLOW → ALL_RED → GREEN`), tracks `desired_state` vs. `actual_state`, arbitrates manual/emergency overrides, and persists every state change to an append-only audit log.

### Core Capabilities
- **Safety-First State Machine:** Enforces non-conflicting greens (`NORTH+SOUTH` vs. `EAST+WEST`), mandatory yellow/all-red clearance phases, and non-negative vehicle queues.
- **Priority & Starvation-Aware Scheduling:** Dynamically scores directions using vehicle priority (`EMERGENCY > TRUCK > FORKLIFT > EMPLOYEE_VEHICLE`), queue depth, wait time, and anti-starvation bonuses.
- **Controller Simulation & Fault Tolerance:** Simulates PLC/signal controller responses (`ACK`, `NACK`, `OFFLINE`, delayed `ACK`). Divergence or timeouts automatically transition the junction into `DEGRADED` or `FAIL_SAFE` modes.
- **Idempotent Telemetry & Crash Recovery:** Deduplicates incoming events via `event_id`, handles out-of-order sequence numbers, and recovers safely to `ALL_RED` / `FAIL_SAFE` if restarted mid-transition.
- **Multi-Junction Operator Console:** Live React/TypeScript dashboard supporting dynamic junction creation, manual overrides, emergency preemption, concurrent stress testing, filterable audit logs, and database backup/restore.

---

## 2. Architecture & Repository Map

The system uses a clean separation between the UI, the API gateway/proxy, the Fastify backend, and the framework-independent domain core:

```text
Operator Browser (React + Vite)
       │
       ▼
Public Vercel API Proxy (api/[...path].js — injects server-side token)
       │
       ▼
Fastify Backend API (backend/src/app.js)
       ├──► Domain State Machine (backend/src/domain.js)
       └──► SQLite Persistence & Audit Log (backend/src/database.js)
