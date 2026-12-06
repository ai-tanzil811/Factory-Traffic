
# `frontend.md` — Operator Console Brief (Figma-first)

## 0. Purpose

Design and build an **Operator Console** that makes the backend's safety behavior visible and controllable. Use this file as both a product brief and a Figma input.

Frontend is intentionally decoupled from `agent.md` — treat the backend as a black box with known endpoints and a real-time feed. Confirm endpoint shapes with `agent.md` before wiring live data.

---

## 1. Design Goals

- Operators understand the junction's true state **at a glance**.
- Desired vs actual signals clearly distinguishable.
- Every command has **visible feedback**: loading, disabled, optimistic, error.
- Degraded/fail-safe states are unmistakable.
- Works across junctions (A, B, C...) with easy switching and creation.
- Responsive and clean — an internal tool, not a marketing page.

---

## 2. Screen Map (Figma frames)

Suggested frames:

1. **Console — Live View (default)**
2. **Console — Manual Mode Active**
3. **Console — Emergency Active**
4. **Console — Degraded / Fail-Safe**
5. **Console — Backend Offline / Error Banner**
6. **Audit & Event History**
7. **Junction Management — Switch + Create**
8. **Concurrent Stress Test — in progress & result**
9. **Component Library** (see §7)

---

## 3. Screen 1 — Live Intersection & Telemetry View

Must show:
- **Visual intersection** with directions (N/S/E/W).
- For each direction: **desired signal** vs **actual signal** (visually distinct — e.g. solid vs dashed, or stacked chips).
- **Queue counts** per direction.
- **Active mode**: `AUTOMATIC | MANUAL | EMERGENCY | DEGRADED | FAIL_SAFE`.
- **Controller status**: `ONLINE | OFFLINE | DEGRADED`.
- **Transition phase** (`GREEN | YELLOW | ALL_RED`) and countdown/remaining time if available.
- **Real-time updates without page reload** — polling, SSE, or WebSocket.

Visual treatment guidance for Figma:
- Green/Yellow/Red chips use traffic-light colors.
- Desired vs actual should never rely on color alone — add icon/label.
- Mode badge in a fixed header so it's always visible.
- Degraded/Fail-safe uses strong warning treatment (persistent banner or border).

---

## 4. Screen 2 — Operator Control & Simulation Panel

Controls:
- **Trigger vehicle arrival** (choose type + direction).
- **Trigger vehicle clearance**.
- **Trigger emergency vehicle**.
- **Manual override**: `MANUAL_GREEN_REQUEST`, `RETURN_TO_AUTOMATIC`.
- **Controller response simulation**: ACK / NACK / OFFLINE / delayed ACK.

Behavior:
- Buttons **disabled during unsafe transitions** with a tooltip explaining why.
- **Optimistic feedback** where safe (e.g. "command sent"), then confirmed by server response.
- **Error banners** for rejected commands (with reason from backend).
- **1-click Concurrent Stress Test button** — fires 4–5 rapid events (e.g. Truck + Emergency + Manual Override) so evaluators can visually verify race-condition handling. Show a small timeline/log of what fired and the resulting state.

---

## 5. Screen 3 — Filterable Audit & Event History

- Table of backend audit log entries.
- Filters: **event type**, **direction**, **mode** (client-side or server-side).
- Clear column headers: timestamp, event, direction, mode, from/to state, reason.
- Empty state, loading state, and error state.
- Pagination or "load more".

---

## 6. Screen 4 — Junction Management & Error Handling

- **Junction switcher** (A/B/C…).
- **Create junction form** (e.g. Junction B) — name + config.
- **Loading states** on create/switch.
- **Graceful error banners** when backend is offline or a command is rejected.
- **Empty states** for junctions with no recent events.

---

## 7. Component Library (Figma)

Design reusable components:

- `SignalChip` (desired + actual variants)
- `ModeBadge` (AUTOMATIC / MANUAL / EMERGENCY / DEGRADED / FAIL_SAFE)
- `ControllerStatusPill`
- `QueueCountBadge`
- `TransitionPhaseIndicator` (with countdown)
- `PrimaryButton / DangerButton / DisabledButton`
- `Banner` (info / warning / error / degraded)
- `AuditTable` + `FilterBar`
- `JunctionSwitcher`
- `StressTestPanel` with event feed

Include states: default, hover, focus, disabled, loading, error.

---

## 8. UX Rules

- **Never show green as "safe" if actual ≠ desired.**
- **Mode is always visible** — even when scrolled.
- **Every mutation** has: pending → success/failure feedback.
- **Degraded/Fail-safe is loud** — persistent banner, not a toast.
- **Command rejections** show the backend's reason, not a generic error.
- **Real-time indicator** shows feed health (live / polling / disconnected).
- **No hidden state** — if the UI is unsure, it says so.

---

## 9. Tech Notes (post-Figma)

Canonical stack: root React/Vite/TypeScript application. Do not add a second Next.js frontend.
- The UI polls the API every two seconds; reconnect/error state is visible.
- Use the typed client in `src/lib/api.ts` and keep desired versus actual signal state distinct.
- Surface API rejection messages in the persistent error banner.
- Display simulated controller actions as simulation; do not imply physical control or safety certification.

---

## 10. Out of Scope for This File

- Backend domain logic, safety invariants, concurrency, persistence — see `agent.md`.
- Do not design raw-state write controls — only intents/commands.

---

## 11. Figma Deliverables Checklist

- [ ] All frames in §2.
- [ ] Component library in §7 with states.
- [ ] Desired vs actual signal treatment.
- [ ] Degraded / Fail-safe banner treatment.
- [ ] Stress test panel wireframe.
- [ ] Audit filter UX.
- [ ] Junction create/switch flow.
- [ ] Error/loading/empty states for each screen.
- [ ] Responsive breakpoints (desktop primary, tablet secondary).

---

## 12. Handoff Note

The canonical Vite console is wired to the Fastify API. Keep the frontend read-heavy — operators observe much more than they command.