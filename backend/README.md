# Fastify API

The API is a single-process service composed of Fastify transport, a junction state machine, SQLite persistence, and a controller **simulator**. It is not a hardware controller and must not be used to actuate physical equipment.

## Local development

From the repository root:

```powershell
pnpm install
pnpm run dev:api
```

The service defaults to `http://localhost:8080` and `backend/data/interlock.db`. `backend/.env.example` documents optional local settings. In production, `DATABASE_PATH` defaults to `/tmp/interlock.db`; the path must be absolute and SQLite creates its parent directory when needed. The service requires an `API_TOKEN` of at least 32 bytes. `CORS_ORIGINS` accepts `*` or a comma-separated list of exact origins; prefer exact HTTPS origins in deployment.

Render Free uses ephemeral storage. Database contents can be lost when the service spins down, restarts, or redeploys; the API logs a warning when its configured database path is temporary.

## API and security controls

- `GET /health/live` is a liveness probe; `GET /health/ready` checks SQLite readiness. Both expose status only.
- All `/api/*` routes require `Authorization: Bearer <API_TOKEN>` when configured. Production startup refuses an empty token.
- The public Vercel proxy adds the service token server-side. Anyone can use the Vercel proxy to read or modify simulator data, including backup/restore; never expose the token through Vite environment variables.
- `CORS_ORIGINS` controls browser read access; `*` allows every origin, while a comma-separated list restricts access to listed origins. CORS is not authentication.
- Fastify Helmet security headers, a 1 MiB request body limit, and rate limits are enabled. Calls through the public Vercel proxy share a rate-limit bucket.
- Structured logs redact authorization and cookie headers. Unexpected request errors return a generic 500 response.

## Persistence and migrations

`src/database.js` applies schema migrations using SQLite `user_version`. The database uses WAL mode, foreign keys, a 5-second busy timeout, full synchronous durability, and indexes for audit/event lookup. State changes and their audit records are committed in the same SQLite transaction; failed writes restore the in-memory state.

Use the backup helper to take a consistent online backup:

```powershell
npm --prefix backend run db:backup -- backend\data\interlock.db backups\interlock-backup.db
```

The target must be new. Copy backups away from the service disk, encrypt them according to your organization's policy, and rehearse a restore.

## State and recovery

The scheduler scores each axis using queue size, vehicle priority, wait time, and starvation protection:

`score = 10 * queue_size + priority + wait_seconds + max(0, wait_seconds - 60) * 20`

Priorities are EMERGENCY 1000, TRUCK 100, FORKLIFT 50, and EMPLOYEE_VEHICLE 10. Normal transitions are `GREEN -> YELLOW (5 seconds) -> ALL_RED (2 seconds) -> GREEN`; each phase timer begins only after the matching simulated controller ACK.

Desired and actual state remain distinct. Only a matching pending command ID may update actual state. NACK, OFFLINE, and timeout latch DEGRADED/FAIL_SAFE behavior and create an all-red command; conflicting greens are rejected for both desired and actual state. If the process restarts mid-transition, recovery persists an all-red request and records `CRASH_RECOVERY`.

## Capacity boundary and operational limitations

- The in-memory worker and junction map require **one API process and one replica**. Do not horizontally scale or share a live SQLite database between replicas.
- Render Free container filesystems are ephemeral; use a paid persistent disk or an external durable database if state must survive service restarts and spin-downs.
- Rate limiting is process-local. Use a shared gateway/limiter if the service architecture changes.
- Audit entries are append-only in the API, but the service does not yet implement archival or retention. Monitor database growth and retain external backups.
- There is no PLC/field-controller adapter, distributed lease, failover controller, formal safety case, or industrial certification. This service is a simulation, not production control software.

Run domain, persistence, API, and config tests with `npm --prefix backend test`. To save the output to `backend/test-results.log`, run `npm --prefix backend run test:log`.
