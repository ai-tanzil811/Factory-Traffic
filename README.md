# Factory Traffic

Factory floor signal and bay interlock demo using Node 22, Fastify, SQLite, and Next.js. MySQL and Docker are not required.

## Run locally

Open two PowerShell terminals:

```powershell
cd "C:\Users\Tanzil\Downloads\Factory Traffic\backend"
npm install
npm run dev
```

```powershell
cd "C:\Users\Tanzil\Downloads\Factory Traffic\frontend"
npm install
npm run dev
```

Open http://localhost:3000. The frontend connects to http://localhost:8080. Change `NEXT_PUBLIC_API_BASE_URL` in `frontend/.env.local` only if you change the API port. SQLite creates `backend/data/interlock.db` automatically.

To inspect stored data in DB Browser for SQLite, open `backend/data/interlock.db`.

## Operator workflow

1. Select the default Junction A or create another junction.
2. Submit vehicle arrivals and clearances, request manual control, or run the concurrent stress test.
3. Use the pending command panel to simulate controller ACK. The five-second yellow and two-second all-red timers start after their respective ACKs.
4. Open Event history and filter the audit log.

## Verify

```powershell
cd "C:\Users\Tanzil\Downloads\Factory Traffic\backend"
npm test
```

From `frontend`, run `npm run typecheck`, `npm run lint`, and `npm run build`.

See [backend/README.md](./backend/README.md) for architecture, invariants, recovery, and known limitations.
