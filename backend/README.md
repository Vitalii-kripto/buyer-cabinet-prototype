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

## C4: editable six-stage API (/api/v2)

Do not apply revision 0002 to the shared database during the development wave.
Use a separate local venv, and the already running local PostgreSQL container:

```powershell
cd E:\APP\buyer-cabinet-prototype\backend
python -m venv .local\c4-venv
.\.local\c4-venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.local\c4-venv\Scripts\python.exe local.py c4-init
.\.local\c4-venv\Scripts\python.exe local.py c4-test
.\.local\c4-venv\Scripts\python.exe local.py c4-http-test
.\.local\c4-venv\Scripts\python.exe local.py c4-serve
```

C4 uses only buyer_cabinet_c4_dev1 on 127.0.0.1:55432 and port 8001.
The test suite deletes test-owned sessions in isolated databases; do not run tests against a live database.
Both versions are served by the same app, with separate workflows. V1 response models and seven-stage records remain unchanged. V1 and V2 session tokens cannot be used through the other version.
Swagger /api/docs and /api/openapi.json expose both contracts.

### V2 HTTP contract

All session endpoints are under /api/v2/sessions. Body keys are strict; no totals or target stages may be supplied.
Create: POST /sessions {initialStage:"received"|"matching"}, 201. Get: GET /sessions/{id}, either capability. Mutations below require employee Bearer and current expectedRevision. Success: 200 authoritative SnapshotV2; no-op PATCH returns unchanged revision/history.

| Route suffix after /sessions/{id} | Method | Body or query |
| --- | --- | --- |
| /items | POST | {expectedRevision, clientName, quantity, unit}; new row pending |
| /items/{itemId} | PATCH | {expectedRevision, clientName?, quantity?, unit?, offer?} |
| /items/{itemId} | DELETE | ?expectedRevision=N; UI confirms deletion before request |
| /advance | POST | {expectedRevision, confirmed?}; confirmed:true required for invoiced->paid and preparing->shipped |
| /invoice/cancel | POST | {expectedRevision, confirmed:true}; only unpaid issued invoice |
| /invoice | GET | either capability; exact stored PDF or valid preliminary original |

offer omitted = unchanged, null = clear, object = replace complete supplier proposal:
{supplierName:string,supplierSku:string,unitPriceKopecks:integer,shippingEta:string|null (optional)}.
Client fields may be edited in received/matching; offer only in matching. No edits after issue unless cancelled before payment. Received->matching imports original offers only for surviving unchanged source rows. Manual additions and modified source rows remain pending. IDs are allocated per record, never reused; sourceId is original identity or null. Explicit zero price is valid, unknown price is null. Quantity 1..1,000,000; at most 100 rows; price 0..100,000,000,000 kopecks; sum/product <= 2^53-1; strings trimmed, client/supplier name and ETA <=240, SKU <=120, unit <=40 characters; reject control/unsupported font glyphs. All money is server-calculated integer kopecks.

SnapshotV2 retains existing keys (sessionId, orderNumber, payer, invoice, stage, revision, stages, view, history, expiresAt) and adds documents. Stage enum received/matching/invoiced/paid/preparing/shipped. Item fields unchanged plus sourceId. Invoice fields retain number, filename, url, isTraining, note and add:
- status unavailable/preliminary/issued, documentId string|null, issuedAt UTC|null, totalKopecks integer|null, matched integer|null, sha256 string|null;
- when unavailable number/filename/url are empty strings (never show a stale number); other metadata null; invoiceAvailable false;
- unchanged matching starts with original preliminary PDF; any effective edit disables preliminary permanently for that record; cancellation also disables it. Generated PDF is always created at matching->invoiced and never regenerated on download.
- documents: [{documentId,number,filename,issuedAt,revision,totalKopecks,matched,sha256,cancelledAt:UTC|null}]. Old bytes are retained in DB within the session lifetime; current download never serves a cancelled document.

History entry retains revision/stage/at, adds type (created, stage_changed, item_added, item_updated, item_removed, invoice_issued, invoice_cancelled) and details. Item events provide itemId and before/after as applicable; stage events from/to; received->matching lists importedOfferItemIds; invoice events identify document. Revision 0 is created, each actual mutation adds exactly 1; no-op leaves unchanged. Error model unchanged; additional 409 codes ITEMS_LOCKED, OFFER_NOT_ALLOWED, ITEM_LIMIT, NO_MATCHED_ITEMS, CONFIRMATION_REQUIRED, INVOICE_NOT_CANCELLABLE; 404 ITEM_NOT_FOUND; 422 AMOUNT_LIMIT, UNSUPPORTED_TEXT, INVALID_REQUEST or validation format; 503 INVOICE_GENERATION_FAILED. Expiry/capacity shared across versions, 24h and 500 active records. Session cleanup cascades documents and history.

### C4 deployment / migration safety (COORD only)

Revision 0002 is additive over 0001; legacy sessions default workflow_version=1, legacy history untouched, new v2 events/items/invoices separate. Old binary legacy reads verified after migration; deploy the dual API before exposing any v2 creates. Do not revert to an old v1-only binary with live v2 capabilities. Downgrade to 0001 is explicitly rejected while any v2 record exists; do not delete v2 data to force downgrade. Backup and verify production migration separately only when authorized. Font/PDF fixture resources must be included in backend build (fonts/ and fixtures/); use pinned runtime requirements. The bundled Noto Sans font is licensed OFL 1.1; see fonts/OFL.txt. Generation requires no network and no system fonts. Local Linux wheel resolution was checked; actual cloud execution and routing remain COORD acceptance.
