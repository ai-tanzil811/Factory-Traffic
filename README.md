# Factory Traffic

Factory Traffic is a **simulation-only** operator console for a four-way factory junction. The canonical UI is React, TypeScript, and Vite in the repository root. A Fastify API stores junction state and an append-only event history in SQLite.

There is no PLC or physical controller integration. This repository is not certified or suitable for operating real traffic, machinery, or other safety-critical equipment.

## Repository layout

| Path | Responsibility |
|---|---|
| `src/` | Vite operator console, API client, and UI tests |
| `api/[...path].js` | Vercel API proxy; validates Cloudflare Access JWTs and adds the private API token |
| `backend/src/domain.js` | Framework-independent signal and junction state machine |
| `backend/src/app.js` | Fastify routes, request controls, audit writes, and controller simulation worker |
| `backend/src/database.js` | SQLite startup, versioned schema, and durability settings |
| `backend/test/` | Domain, API, configuration, and backup tests |
| `backend/Dockerfile` | Non-root Fastify container for Render's Docker web service |
| `render.yaml` | Render Free API service configuration |
| `vercel.json` | Static Vite build, SPA fallback, security headers, and API function limits |

The duplicate Next.js frontend was removed; root Vite is the only supported operator UI.

## Local development

Use Node.js 22.18 or newer in the Node 22 line. In PowerShell, copy the backend example environment file if you want to override defaults:

```powershell
Copy-Item backend\.env.example backend\.env
```

Start the API and UI in separate terminals:

```powershell
pnpm install
pnpm run dev:api
```

```powershell
pnpm run dev
```

The API listens on port 8080 and stores its local database at `backend/data/interlock.db`. Vite serves the UI on port 8443 and proxies `/api` requests to the API. Open the Vite URL shown in the terminal. The UI does not create a junction as a side effect; use **Junctions → Create junction**.

## Verification

```powershell
pnpm run typecheck
pnpm test
pnpm run build
pnpm run test:api
pnpm --dir backend run test:log
node --check "api/[...path].js"
```

The backend test log is saved to `backend/test-results.log`.

The API also has database backup and restore commands (and corresponding `/api/system/backup` and `/api/system/restore` endpoints in the operator console):

```powershell
npm --prefix backend run db:backup -- backend\data\interlock.db backups\interlock-backup.db
npm --prefix backend run db:restore -- backups\interlock-backup.db backend\data\interlock.db
```

The destination must not already exist. Store backups outside the service volume and test restoration regularly.

## Cloud deployment

The supported reference topology is:

```text
Operator browser
  -> Cloudflare Access
  -> Vercel static Vite UI + authenticated API proxy
  -> private-token Fastify API on Render Free
  -> SQLite database on ephemeral /tmp storage
```

### 1. Deploy the API

Deploy the repository using `render.yaml`. The Free web service uses the backend Dockerfile and stores SQLite at `/tmp/interlock.db`; no persistent disk is attached. Render Free can spin the service down, and local files can be lost on spin-down, restart, or redeploy, so database state and audit history are **not durable**. The blueprint generates `API_TOKEN`; keep it secret. Set `CORS_ORIGINS` to the exact HTTPS origin of the Vercel site, with no trailing slash. `*` and comma-separated origins are supported, but exact origins are preferred.

Check `https://<api-host>/health/ready` returns `200` and `{"status":"ready"}`.

### 2. Configure Vercel

Import the repository with the **repository root** as the project root. Vercel uses `vercel.json`, builds `dist`, and serves the root Vite application. Set these server-side environment variables:

| Variable | Value |
|---|---|
| `API_BACKEND_URL` | Render API origin, e.g. `https://factory-traffic-api.onrender.com` |
| `BACKEND_API_TOKEN` | Copy the generated Render `API_TOKEN` value |
| `ACCESS_ISSUER` | Cloudflare Access team issuer, e.g. `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUDIENCE` | Audience tag for the Cloudflare Access application |
| `ACCESS_JWKS_URL` | Optional; defaults to `${ACCESS_ISSUER}/cdn-cgi/access/certs` |
| `VITE_API_BASE_URL` | `/api` (default) |

Do not use a `VITE_` prefix for the backend token or Access settings; Vite variables are public browser code.

### 3. Enforce operator access

Create a Cloudflare Access self-hosted application for the production Vercel hostname and allow only the intended operator identities/groups. Ensure requests to `/api/*` pass through Access and include `Cf-Access-Jwt-Assertion`. The Vercel function verifies the JWT issuer, audience, signature, and expiry before forwarding any request. Calls to the API without a valid Access JWT fail closed.

The Fastify API independently requires `API_TOKEN` for every `/api/*` route. The service token is added only by the Vercel function; it is never bundled into browser code. Do not expose the API token in logs, client-side environment variables, or screenshots.

### 4. Confirm the deployment

1. Verify the API readiness endpoint and Vercel UI load.
2. Verify an unauthenticated request to the Vercel `/api/junctions` endpoint returns `401`.
3. Sign in through Cloudflare Access and verify the junction list and health state load.
4. Create a test junction, submit a test arrival, acknowledge the simulated controller command, and confirm the audit entry is present while the service remains running.
5. Download backups and store them outside Render. Do not expect state to survive a spin-down, restart, or redeploy on the Free tier.

## Runtime and data limits

- SQLite is supported here as a single-writer, single-API-instance deployment. Do not scale the API horizontally or mount the same SQLite database read/write on multiple instances.
- Render Free has an ephemeral filesystem; `/tmp/interlock.db` can be lost whenever the service spins down, restarts, or redeploys. The API logs a warning when it uses ephemeral storage.
- `DATABASE_PATH` must be absolute. Production startup fails unless `API_TOKEN` is at least 32 bytes and `CORS_ORIGINS` is `*` or contains exact HTTPS origins only.
- Health endpoints are public for platform probes; they expose only liveness/readiness status.
- Audit history is append-only while the database exists, but Render Free storage is temporary and there is no automatic backup or retention.
- If availability, write throughput, multi-instance failover, or retention requirements exceed a single SQLite-backed API, move to a managed server database and shared durable job/lease design before scaling.

## Operational safety boundary

This application simulates signal requests, controller acknowledgements, timings, degraded modes, and crash recovery. A successful build, passing tests, and a cloud deployment do **not** make it safe for physical actuation. Real equipment use requires controller-specific requirements, independent hazard analysis, formal safety engineering and certification, hardware-in-the-loop tests, a fail-safe design validated independently of this application, and an industrial cybersecurity review.
