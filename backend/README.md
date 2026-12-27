# Buyer cabinet v2 — backend

Training-only FastAPI service. PostgreSQL is the sole runtime source of order and session state; the pinned fixture files are used for explicit seeding and identity checks, never as a fallback. No actual payment, dispatch, ERP integration or production identity system.

## Local Windows setup (Python 3.13, Docker Desktop)

Run from `backend/`:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe local.py up
.\.venv\Scripts\python.exe local.py migrate
.\.venv\Scripts\python.exe local.py seed
.\.venv\Scripts\python.exe local.py serve
```

The launcher creates an ignored local password file `.env.local` on first use, and explicitly uses the isolated local DB at 127.0.0.1:55432, independent of any externally set DATABASE_URL. Compose has its own container `buyer-cabinet-v2-db`, named volume `buyer-cabinet-v2-data`, and network `buyer-cabinet-v2-net`. If the default dedicated subnet is occupied on another host, choose an unused subnet via the local environment variable BUYER_DB_SUBNET before creation. Do not prune or modify unrelated Docker networks. Do not delete the volume to restart the API.

Health: http://127.0.0.1:8000/api/v1/health  
Swagger UI: http://127.0.0.1:8000/api/docs  
OpenAPI: http://127.0.0.1:8000/api/openapi.json

Tests use a separate PostgreSQL database `buyer_cabinet_test` and refuse to run destructive test cleanup against any other database. Run:

```powershell
.\.venv\Scripts\python.exe local.py test
```

The tests exercise actual PostgreSQL and independent HTTP server processes, all seven lifecycle stages, immutable source records, exact PDF downloads, expiry, capabilities, concurrency, transactional rollback and capacity.

## Contract and state

- `GET /api/v1/demo?stage=matching` is a read-only projection; it never creates sessions or history.
- `POST /api/v1/sessions` creates an independent demo starting in received or matching. Keep its separate reader and employee opaque capabilities private; they expire after 24 hours, and only their SHA-256 hashes are stored.
- `GET /api/v1/sessions/{sessionId}` uses either capability; `POST .../advance` requires the employee capability and expectedRevision. A row lock plus one transaction makes the next revision and history event atomic. Replays/stale revisions and terminal stages return 409.
- Admission uses a PostgreSQL transaction advisory lock, expires old sessions and caps active sessions at 500. All API responses are no-store. Database failures do not simulate successful reads or writes.
- The paid, preparing and shipped stages concern the nine positions of the fixed training invoice (13178600 kopecks). Position 10 remains pending; payment and dispatch are simulations.

## Deployment boundary

Backend ASGI app: `app.main:app`; serverless entrypoint `api/index.py` exports it. The coordinator owns cloud project routing, server-only DATABASE_URL, migration, seed, frontend proxy, and cloud validation. For authorized cloud provisioning run explicit `python -m alembic upgrade head` then `python -m app.seed` with DATABASE_URL set privately; never use local.py for cloud. Neither startup nor HTTP GET migrates or seeds a database. The local tests do not establish Vercel/Neon compatibility. Initial downgrade is destructive and is only for an isolated test database; never use it as a production rollback plan. Preserve v1 main until accepted.
