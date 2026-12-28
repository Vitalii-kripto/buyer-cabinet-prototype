"""Black-box API checks against the dedicated actual PostgreSQL test database."""
import csv
import hashlib
import json
import os
import secrets
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.engine import make_url

from app.db import engine, history, orders, positions, sessions
from app.main import app

ROOT = Path(__file__).resolve().parents[1]
API = "/api/v1"
STAGES = ["received", "matching", "offer", "invoiced", "paid", "preparing", "shipped"]
LABELS = ["Заявка получена", "Подбираем товары", "Предложение готово", "Счёт выставлен", "Оплата получена", "Готовим к отгрузке", "Товары отгружены"]
PDF_SHA = "2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd"
SOURCE = json.loads((ROOT / "fixtures/order.json").read_text(encoding="utf-8"))
with (ROOT / "fixtures/positions.csv").open(encoding="utf-8-sig", newline="") as f:
    CSV = list(csv.DictReader(f))


@pytest.fixture(autouse=True)
def clean_test_sessions():
    url = make_url(os.environ["DATABASE_URL"])
    assert (url.host, url.port) == ("127.0.0.1", 55432) and url.database in ("buyer_cabinet_test", "buyer_cabinet_c4_dev1", "buyer_cabinet_c5_dev1", "buyer_cabinet_c7_dev1","buyer_cabinet_c8_dev1","buyer_cabinet_c8_compat"), "Refusing to modify a non-test database"
    with engine().begin() as conn:
        conn.execute(delete(sessions))
    yield
    with engine().begin() as conn:
        conn.execute(delete(sessions))


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


def auth(token):
    return {"Authorization": "Bearer " + token}


def new(client, stage="received"):
    r = client.post(API + "/sessions", json={"initialStage": stage})
    assert r.status_code == 201, r.status_code
    assert r.headers["cache-control"] == "no-store"
    data = r.json()
    assert set(data) == {"sessionId", "readerToken", "employeeToken", "expiresAt", "snapshot"}
    assert len(data["readerToken"]) == len(data["employeeToken"]) == 43
    assert data["readerToken"] != data["employeeToken"]
    assert data["snapshot"]["sessionId"] == data["sessionId"]
    assert data["snapshot"]["expiresAt"] == data["expiresAt"]
    return data


def session_url(s):
    return API + "/sessions/" + s["sessionId"]


def step(client, s, revision):
    return client.post(session_url(s) + "/advance", headers=auth(s["employeeToken"]), json={"expectedRevision": revision})


def assert_error(response, status, code):
    assert response.status_code == status
    assert response.headers["cache-control"] == "no-store"
    assert set(response.json()["detail"]) == {"code", "message"}
    assert response.json()["detail"]["code"] == code


def assert_snapshot(snap, stage):
    assert set(snap) == {"sessionId", "orderNumber", "payer", "invoice", "stage", "revision", "stages", "view", "history", "expiresAt"}
    assert snap["orderNumber"] == "853933"
    assert snap["payer"] == SOURCE["payer"]
    assert snap["invoice"] == SOURCE["invoice"]
    assert snap["stage"] == stage
    assert [x["id"] for x in snap["stages"]] == STAGES
    assert [x["label"] for x in snap["stages"]] == LABELS
    assert all(set(x) == {"id", "label", "description", "next", "action"} and all(x[k] for k in ("description", "next", "action")) for x in snap["stages"])
    v = snap["view"]
    assert set(v) == {"items", "matched", "pending", "count", "totalKopecks", "invoiceAvailable", "paymentLabel", "paymentStatus", "paidKopecks", "fulfillmentStatus"}
    received = stage == "received"
    paid = stage in ("paid", "preparing", "shipped")
    expected_sum = sum(int(row["quantity"]) * int(row["unitPriceKopecks"]) for row in CSV if row["unitPriceKopecks"])
    assert expected_sum == 13178600
    assert (v["matched"], v["pending"], v["count"], v["totalKopecks"]) == ((0, 10, 10, None) if received else (9, 1, 10, expected_sum))
    assert v["invoiceAvailable"] is not received
    assert v["paymentStatus"] == ("not_invoiced" if received else "paid" if paid else "unpaid")
    assert v["paymentLabel"] == ("Счёта ещё нет" if received else "Оплачено (демо)" if paid else "Не оплачено")
    assert v["paidKopecks"] == (expected_sum if paid else None)
    assert v["fulfillmentStatus"] == (stage if stage in ("preparing", "shipped") else "not_started")
    assert len(v["items"]) == 10
    for item, row in zip(v["items"], CSV, strict=True):
        assert item["id"] == int(row["id"])
        assert item["quantity"] == int(row["quantity"])
        assert item["clientName"] == row["clientName"]
        assert item["unit"] == row["unit"]
        is_pending = received or row["status"] == "pending"
        for field in ("supplierName", "supplierSku", "shippingEta"):
            assert item[field] == (None if is_pending else row[field])
        assert item["unitPriceKopecks"] == (None if is_pending else int(row["unitPriceKopecks"]))
        assert item["lineTotalKopecks"] == (None if is_pending else int(row["quantity"]) * int(row["unitPriceKopecks"]))
        assert item["status"] == ("pending" if is_pending else "matched")
    if paid:
        current = snap["stages"][STAGES.index(stage)]["description"]
        assert "9" in current and "1 позиция" in current and "не входит" in current


def assert_pdf(r):
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["content-disposition"] == 'attachment; filename="invoice-demo.pdf"'
    assert r.headers["cache-control"] == "no-store"
    assert len(r.content) == 79481
    assert hashlib.sha256(r.content).hexdigest() == PDF_SHA
    assert r.content == (ROOT / "fixtures/invoice-demo.pdf").read_bytes()


def test_health_and_docs(client):
    r = client.get(API + "/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "database": "ok"}
    assert r.headers["cache-control"] == "no-store"
    assert client.get("/api/docs").status_code == 200
    schema = client.get("/api/openapi.json").json()
    assert {p for p in schema["paths"] if p.startswith(API + "/")} == {API + p for p in ("/health", "/demo", "/demo/invoice", "/sessions", "/sessions/{sessionId}", "/sessions/{sessionId}/advance", "/sessions/{sessionId}/invoice")}
    assert set(schema["components"]["schemas"]["Snapshot"]["required"]) == {"sessionId", "orderNumber", "payer", "invoice", "stage", "revision", "stages", "view", "history", "expiresAt"}


@pytest.mark.parametrize("stage", STAGES)
def test_public_preview_and_invoice(client, stage):
    r = client.get(API + "/demo", params={"stage": stage})
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    snap = r.json()
    assert_snapshot(snap, stage)
    assert (snap["sessionId"], snap["revision"], snap["history"], snap["expiresAt"]) == (None, 0, [], None)
    pdf = client.get(API + "/demo/invoice", params={"stage": stage})
    if stage == "received":
        assert_error(pdf, 409, "INVOICE_UNAVAILABLE")
    else:
        assert_pdf(pdf)
    with engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(sessions)) == 0
        assert conn.scalar(select(func.count()).select_from(history)) == 0
        assert conn.scalar(select(orders.c.source_payment_status)) == "unpaid"


def test_default_and_invalid_input(client):
    assert client.get(API + "/demo").json()["stage"] == "matching"
    for payload in ({"initialStage": "paid"}, {}, {"initialStage": "received", "price": 0}):
        assert client.post(API + "/sessions", json=payload).status_code == 422
    assert client.get(API + "/demo", params={"stage": "unknown"}).status_code == 422
    s = new(client)
    for payload in ({"expectedRevision": -1}, {"expectedRevision": True}, {"expectedRevision": 0.0}, {"expectedRevision": "0"}, {"expectedRevision": 0, "stage": "shipped"}, {}):
        assert client.post(session_url(s) + "/advance", headers=auth(s["employeeToken"]), json=payload).status_code == 422
    assert client.get(session_url(s), headers=auth(s["readerToken"])).json()["revision"] == 0


def test_all_transitions_and_partial_fulfillment(client):
    s = new(client)
    assert_snapshot(s["snapshot"], "received")
    assert s["snapshot"]["history"][0]["stage"] == "received"
    assert_error(client.get(session_url(s) + "/invoice", headers=auth(s["readerToken"])), 409, "INVOICE_UNAVAILABLE")
    for n, stage in enumerate(STAGES[1:], 1):
        r = step(client, s, n - 1)
        assert r.status_code == 200
        snap = r.json()
        assert_snapshot(snap, stage)
        assert snap["revision"] == n
        assert [e["stage"] for e in snap["history"]] == STAGES[:n + 1]
        assert [e["revision"] for e in snap["history"]] == list(range(n + 1))
        times = [datetime.fromisoformat(e["at"]) for e in snap["history"]]
        assert all(t.utcoffset() == timedelta(0) for t in times)
        assert times == sorted(times)
        for token in (s["readerToken"], s["employeeToken"]):
            assert client.get(session_url(s), headers=auth(token)).json() == snap
        assert_pdf(client.get(session_url(s) + "/invoice", headers=auth(s["readerToken"])))
        assert_error(step(client, s, n - 1), 409, "STALE_REVISION")
    assert_error(step(client, s, 6), 409, "TERMINAL_STAGE")
    assert client.get(session_url(s), headers=auth(s["readerToken"])).json() == snap
    with engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(history)) == 7
        assert conn.scalar(select(orders.c.source_payment_status)) == "unpaid"


def test_isolation_capability_hashes_and_expiry(client):
    a, b = new(client, "matching"), new(client, "received")
    assert a["sessionId"] != b["sessionId"]
    assert step(client, a, 0).json()["stage"] == "offer"
    assert client.get(session_url(b), headers=auth(b["readerToken"])).json() == b["snapshot"]
    for token in (a["readerToken"], a["employeeToken"], secrets.token_urlsafe(32)):
        assert_error(client.get(session_url(b), headers=auth(token)), 401, "INVALID_CAPABILITY")
        assert_error(client.get(session_url(b) + "/invoice", headers=auth(token)), 401, "INVALID_CAPABILITY")
        assert_error(client.post(session_url(b) + "/advance", headers=auth(token), json={"expectedRevision": 0}), 401, "INVALID_CAPABILITY")
    assert_error(client.get(session_url(a)), 401, "INVALID_CAPABILITY")
    assert_error(client.get(API + "/sessions/invalid", headers=auth(a["readerToken"])), 401, "INVALID_CAPABILITY")
    assert_error(client.post(session_url(a) + "/advance", headers=auth(a["readerToken"]), json={"expectedRevision": 1}), 403, "READ_ONLY")
    with engine().begin() as conn:
        row = conn.execute(select(sessions).where(sessions.c.id == UUID(a["sessionId"]))).mappings().one()
        assert row["reader_hash"] == hashlib.sha256(a["readerToken"].encode()).hexdigest()
        assert row["employee_hash"] == hashlib.sha256(a["employeeToken"].encode()).hexdigest()
        started = conn.scalar(select(history.c.at).where(history.c.session_id == row["id"], history.c.revision == 0))
        assert row["expires_at"] - started == timedelta(hours=24)
        conn.execute(update(sessions).where(sessions.c.id == row["id"]).values(expires_at=datetime.now(timezone.utc) - timedelta(seconds=1)))
    assert_error(client.get(session_url(a), headers=auth(a["readerToken"])), 401, "INVALID_CAPABILITY")
    assert_error(client.get(session_url(a) + "/invoice", headers=auth(a["employeeToken"])), 401, "INVALID_CAPABILITY")
    assert_error(step(client, a, 1), 401, "INVALID_CAPABILITY")
    new(client)
    with engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(sessions).where(sessions.c.id == UUID(a["sessionId"]))) == 0
        assert conn.scalar(select(func.count()).select_from(history).where(history.c.session_id == UUID(a["sessionId"]))) == 0


def test_concurrent_same_revision(client):
    s = new(client)
    barrier = Barrier(2)

    def concurrent():
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            return step(c, s, 0)

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: concurrent(), range(2)))
    assert sorted(r.status_code for r in responses) == [200, 409]
    assert_error(next(r for r in responses if r.status_code == 409), 409, "STALE_REVISION")
    readback = client.get(session_url(s), headers=auth(s["readerToken"])).json()
    assert readback["stage"] == "matching" and readback["revision"] == 1
    assert len(readback["history"]) == 2


def test_capacity_concurrent_admission(client):
    expiry = datetime.now(timezone.utc) + timedelta(hours=24)
    rows = [
        dict(id=uuid4(), order_number="853933", reader_hash=hashlib.sha256(f"r{i}".encode()).hexdigest(), employee_hash=hashlib.sha256(f"e{i}".encode()).hexdigest(), stage="received", revision=0, expires_at=expiry)
        for i in range(499)
    ]
    with engine().begin() as conn:
        conn.execute(insert(sessions), rows)
        conn.execute(insert(history), [dict(session_id=r["id"], revision=0, stage="received", at=expiry-timedelta(hours=24)) for r in rows])
    barrier = Barrier(2)

    def admit():
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            return c.post(API + "/sessions", json={"initialStage": "matching"})

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: admit(), range(2)))
    assert sorted(r.status_code for r in results) == [201, 429]
    assert_error(next(r for r in results if r.status_code == 429), 429, "SESSION_CAPACITY")
    assert_error(client.post(API + "/sessions", json={"initialStage": "received"}), 429, "SESSION_CAPACITY")
    with engine().begin() as conn:
        assert conn.scalar(select(func.count()).select_from(sessions)) == 500
        assert conn.scalar(select(func.count()).select_from(history)) == 500
        conn.execute(update(sessions).where(sessions.c.id == rows[0]["id"]).values(expires_at=datetime.now(timezone.utc)-timedelta(seconds=1)))
    new(client)
    with engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(sessions)) == 500
        assert conn.scalar(select(func.count()).select_from(history)) == 500
        assert conn.scalar(select(func.count()).select_from(history).where(history.c.session_id == rows[0]["id"])) == 0


def test_template_immutable(client):
    from sqlalchemy.exc import DBAPIError
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(positions).where(positions.c.id == 1).values(quantity=1))
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(orders).values(source_payment_status="unpaid"))
    assert_snapshot(client.get(API + "/demo").json(), "matching")


def test_real_http_restart_persistence():
    # Two independent Uvicorn processes, same real DB; only this test-owned port.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"

    def start():
        p = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port), "--no-access-log"], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 15
        try:
            while time.monotonic() < deadline:
                if p.poll() is not None:
                    raise RuntimeError("Test server exited")
                try:
                    with httpx.Client(trust_env=False, timeout=1) as c:
                        if c.get(base + API + "/health").status_code == 200:
                            return p
                except httpx.HTTPError:
                    pass
                time.sleep(0.15)
            raise RuntimeError("Test server not ready")
        except BaseException:
            stop(p)
            raise

    def stop(p):
        p.terminate()
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait(timeout=5)

    first = start()
    try:
        with httpx.Client(base_url=base, trust_env=False, timeout=10) as c:
            s = new(c)
            for n in range(4):
                r = step(c, s, n)
                assert r.status_code == 200
            saved = r.json()
            assert saved["stage"] == "paid"
    finally:
        stop(first)
    second = start()
    try:
        with httpx.Client(base_url=base, trust_env=False, timeout=10) as c:
            assert c.get(session_url(s), headers=auth(s["readerToken"])).json() == saved
            assert step(c, s, 4).json()["stage"] == "preparing"
            assert step(c, s, 5).json()["stage"] == "shipped"
            assert_pdf(c.get(session_url(s) + "/invoice", headers=auth(s["readerToken"])))
    finally:
        stop(second)

def test_atomic_rollback_when_history_write_fails(client):
    from sqlalchemy import text
    s = new(client)
    with engine().begin() as conn:
        conn.execute(text("CREATE FUNCTION test_reject_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.revision = 1 THEN RAISE EXCEPTION 'test-only failure'; END IF; RETURN NEW; END; $$"))
        conn.execute(text("CREATE TRIGGER test_reject_history BEFORE INSERT ON history FOR EACH ROW EXECUTE FUNCTION test_reject_history()"))
    try:
        response = step(client, s, 0)
        assert_error(response, 503, "DATABASE_UNAVAILABLE")
        assert client.get(session_url(s), headers=auth(s["readerToken"])).json() == s["snapshot"]
        with engine().connect() as conn:
            assert conn.scalar(select(sessions.c.revision).where(sessions.c.id == UUID(s["sessionId"]))) == 0
            assert conn.scalar(select(func.count()).select_from(history)) == 1
    finally:
        with engine().begin() as conn:
            conn.execute(text("DROP TRIGGER test_reject_history ON history"))
            conn.execute(text("DROP FUNCTION test_reject_history()"))
    assert step(client, s, 0).json()["revision"] == 1


def test_db_outage_returns_safe_no_store_503():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = dict(os.environ, DATABASE_URL=f"postgresql+psycopg://buyer:invalid@127.0.0.1:{port}/buyer_cabinet_test")
    code = """
from fastapi.testclient import TestClient
from app.main import app
with TestClient(app, raise_server_exceptions=False) as c:
    for path in ("/api/v1/health", "/api/v1/demo", "/api/v1/demo/invoice"):
        r = c.get(path)
        assert r.status_code == 503
        assert r.json()["detail"]["code"] == "DATABASE_UNAVAILABLE"
        assert r.headers["cache-control"] == "no-store"
    r = c.post("/api/v1/sessions", json={"initialStage":"received"})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "DATABASE_UNAVAILABLE"
"""
    result = subprocess.run([sys.executable, "-c", code], cwd=ROOT, env=env, capture_output=True, text=True, timeout=35)
    assert result.returncode == 0
    assert "invalid@" not in result.stderr and "postgresql://" not in result.stderr
