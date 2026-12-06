```markdown
# Environment Test — Factory Floor Traffic & Bay Interlock System

**Verified:** 2026-12-07  
**Machine:** Windows (user: Tanzil)  
**Purpose:** Confirm local machine is capable of running the assessment stack before scaffolding the project.

---

## 1. Verification Command Run

```powershell
node -v; npm -v; pnpm -v; python --version; pip --version; docker -v; git --version; sqlite3 --version; psql --version
```

---

## 2. Raw Results

```text
node -v        → v22.18.0                          ✅ Installed
npm -v         → 10.9.3                            ✅ Installed
pnpm -v        → NOT INSTALLED                     ⚠️  Optional, not needed
python --version → Python 3.11.7 (MSYS2 ucrt64)    ⚠️  Installed (non-standard toolchain)
pip --version  → pip 26.1.2 (MSYS2 ucrt64)         ⚠️  Tied to MSYS2 Python
docker -v      → NOT INSTALLED                     ⚠️  Optional, not needed
git --version  → 2.39.1.windows.1                  ✅ Installed
sqlite3 --version → 3.42.0                         ✅ Installed
psql --version → NOT INSTALLED                     ⚠️  Optional, not needed
```

---

## 3. Verdict

**Ready to start. No installs required.**

The assessment stack will be built with:

| Layer     | Choice                              | Rationale                                       |
|-----------|-------------------------------------|-------------------------------------------------|
| Backend   | **Node 22 + Fastify**               | Node 22 LTS already installed                   |
| Database  | **SQLite via `better-sqlite3`**     | CLI already present; no server; persists to disk |
| Frontend  | **Next.js 16** (React + TypeScript) | Patched stable release; Node 22 supported       |
| Real-time | **SSE** (polling fallback)          | Simplest with Fastify                           |
| Controller sim | In-process worker + `setTimeout` | No `sleep()` — satisfies non-blocking rule    |

---

## 4. Tool-by-Tool Assessment

| Tool | Status | Action for this project |
|---|---|---|
| **Node.js v22.18.0** | ✅ Present | Use for backend + frontend |
| **npm 10.9.3** | ✅ Present | Primary package manager |
| **Git 2.39.1** | ✅ Present | Init repo, commit, push |
| **SQLite 3.42.0** | ✅ Present | Persistence layer |
| **better-sqlite3 (Node)** | ✅ Verified | Native Node SQLite insert/read check passed |
| **MySQL** | ❌ Not installed; not required | This project uses local SQLite |
| **Python 3.11.7 (MSYS2)** | ⚠️ Present, non-standard | **Do not use** — MSYS2 toolchain breaks native extensions |
| **pip 26.1.2 (MSYS2)** | ⚠️ Tied to MSYS2 Python | Not used |
| **pnpm** | ❌ Missing | Ignore — `npm` is sufficient |
| **Docker** | ❌ Missing | Ignore — not needed with SQLite |
| **psql** | ❌ Missing | Ignore — not using PostgreSQL |

---

## 5. Caveat: MSYS2 Python

The installed Python (`C:\msys64\ucrt64\...`) is from the **MSYS2 toolchain**, not standard Windows Python. It:

- Works for pure-Python packages.
- Frequently breaks on packages with native extensions (`pydantic-core`, `psycopg2`, `uvloop`, etc.).
- Can shadow a system Python if one is later installed.

**Decision:** Use **Node for the backend** to avoid this issue entirely.

If a Python backend is ever needed:
1. Install standard Python 3.12 from [python.org](https://www.python.org/downloads/) or `winget install Python.Python.3.12`.
2. Create a fresh venv from that interpreter.
3. Do **not** reuse the MSYS2 Python.

---

## 6. Pre-Flight Checks

### 6.1 Verify `better-sqlite3` works with the local Node build — PASS

```powershell
mkdir backend
cd backend
npm init -y
npm install better-sqlite3
mkdir data
```

Create `test-sqlite.js`:

```javascript
const Database = require('better-sqlite3');
const db = new Database('./data/test.db');
db.exec('CREATE TABLE IF NOT EXISTS ping (id INTEGER PRIMARY KEY, msg TEXT)');
db.prepare('INSERT INTO ping (msg) VALUES (?)').run('hello');
console.log(db.prepare('SELECT * FROM ping').all());
```

Run:

```powershell
node test-sqlite.js
```

**Expected:** `[ { id: 1, msg: 'hello' } ]`

**Executed:** PASS. The package loaded with the local Node 22 runtime and inserted/read a SQLite row. The backend's Vitest suite also exercises the native binding.

This is the single highest-risk check on this machine — if it passes, persistence is proven to work end-to-end.

### 6.2 Confirm required ports are free

```powershell
netstat -ano | findstr :8080
netstat -ano | findstr :3000
```

If either returns a PID, reassign the port (`8081` for backend) and update `.env` and the frontend API base URL accordingly.

### 6.3 Confirm Git identity is set

```powershell
git config --global user.name
git config --global user.email
```

If empty:

```powershell
git config --global user.name "Tanzil"
git config --global user.email "your@email.com"
```

---

## 7. Scaffolding Plan (post-verification)

Order matters — this sequence unblocks everything fastest:

1. **Create project root and init repo**
   ```powershell
   cd C:\Users\Tanzil
   mkdir factory-interlock
   cd factory-interlock
   git init
   ```

2. **Add planning docs** — `agent.md`, `frontend.md`, `environment test.md` — to the repo root and commit.

3. **Scaffold backend**
   ```powershell
   mkdir backend
   cd backend
   npm init -y
   npm install fastify better-sqlite3
   npm install --save-dev nodemon
   ```

4. **Prove SQLite works** (section 6.1 above).

5. **Scaffold frontend**
   ```powershell
   cd ..
   npx create-next-app@latest frontend --typescript --tailwind --eslint --app --no-src-dir
   cd frontend
   npm run dev
   ```
   Verify `http://localhost:3000` loads.

6. **Start backend dev server** and confirm it listens on `:8080` with a `/health` route.

7. **Verify end-to-end**: frontend fetches `/api/junctions` from backend without CORS errors.

---

## 8. Expected `.env` Files

### `backend/.env`

```env
PORT=8080
NODE_ENV=development
DB_CLIENT=sqlite
DB_FILENAME=./data/interlock.db
CORS_ORIGIN=http://localhost:3000
```

### `frontend/.env.local`

```env
NEXT_PUBLIC_API_BASE_URL=http://localhost:8080
```

---

## 9. Things Explicitly Out of Scope

The following are **not** installed and **not** required:

- `pnpm` — `npm` covers this project.
- `docker` / `docker-compose` — unnecessary with SQLite.
- `MySQL` — not used; the app persists to SQLite.
- `psql` / PostgreSQL server — not used.
- MSYS2-based Python toolchain — bypassed by choosing Node backend.

---

## 10. Summary Snapshot

```text
OS:              Windows
Node.js:         v22.18.0 (LTS)         ✅
npm:             10.9.3                 ✅
Git:             2.39.1.windows.1       ✅
SQLite CLI:      3.42.0                 ✅
better-sqlite3:  installed; test passed ✅
MySQL:           not installed          —   (not required)
Python:          3.11.7 (MSYS2 ucrt64)  ⚠️  (not used)
pnpm:            not installed          —   (not required)
Docker:          not installed          —   (not required)
psql:            not installed          —   (not required)

Stack decision:  Node 22 + Fastify + SQLite + Next.js 16
Status:          Implemented; backend tests and frontend checks pass
```