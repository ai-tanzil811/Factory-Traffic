# Environment and Stack Verification

**Verified:** 2026-12-07  
**Runtime:** Windows, Node.js 22.18.0, npm 10.9.3

## Local prerequisites

| Component | Status | Use |
|---|---|---|
| Node.js 22 | Installed | Vite UI, Fastify API, build and test commands |
| pnpm 10 | Enabled through Corepack | Root Vite app and Figma Make scripts |
| npm | Installed | Standalone backend package manager |
| SQLite CLI 3.42.0 | Installed | Local database inspection |
| `better-sqlite3` | Installed and previously verified with a Node insert/read check | API persistence |
| MySQL | Not installed and not required | This application uses SQLite |
| Docker | Not installed locally | Optional for local work; the API container is built by the cloud host |
| PostgreSQL | Not installed and not required for this single-instance SQLite deployment | Consider a managed database before multi-instance scaling |

No MySQL installation is needed.

## Current application stack

- **UI:** React 19, TypeScript, Vite 8, Tailwind CSS 4.
- **API:** Node.js 22, Fastify 5, `better-sqlite3`.
- **Tests:** Vitest for the UI API client and backend domain/API/config/persistence.
- **Production UI:** Vercel static deployment with a serverless API proxy.
- **Production API:** Fastify Docker image on a persistent-volume host; `render.yaml` provides a Render reference.
- **Operator access:** Cloudflare Access JWT validation at the Vercel proxy; the API also requires a private service token.

The former Next.js frontend was removed. The root Vite application is the only supported operator UI.

## Local run

From the repository root, install once and start the API and UI in separate PowerShell terminals:

```powershell
pnpm install
pnpm run dev:api
```

```powershell
pnpm run dev
```

The API uses port 8080 and `backend/data/interlock.db`; Vite uses port 8443 and proxies API requests. Optional backend environment variables are listed in `backend/.env.example`.

## Production constraints

- Production API startup requires an absolute `DATABASE_PATH` on a durable volume and an `API_TOKEN` of at least 32 bytes.
- SQLite is supported as a single-writer database for one API process/replica. Do not mount the same live database read/write on multiple replicas.
- The Vercel proxy must validate Cloudflare Access tokens and keep `BACKEND_API_TOKEN` server-side.
- All controller actions and signal states are simulated. No hardware controller is connected or certified for physical operation.

See [README.md](./README.md) for deployment steps, environment variables, verification, backups, and operational limits.
