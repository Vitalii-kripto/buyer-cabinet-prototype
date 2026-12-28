"""C4 contract tests: real PostgreSQL, independent document extraction and render."""
import hashlib
import io
import json
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Barrier
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader
import pypdfium2 as pdfium
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app.db import engine, sessions, v2_events, v2_invoices, v2_items
from app.main import app

ROOT = Path(__file__).resolve().parents[1]
BASE = "/api/v2"
SOURCE = json.loads((ROOT / "fixtures/order.json").read_text(encoding="utf-8"))
STAGES = ["received", "matching", "invoiced", "paid", "preparing", "shipped"]
PDF_SHA = "2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd"


@pytest.fixture
def client():
    url = make_url(os.environ["DATABASE_URL"])
    assert (url.host, url.port) == ("127.0.0.1", 55432) and url.database in ("buyer_cabinet_c4_dev1", "buyer_cabinet_test", "buyer_cabinet_c5_dev1", "buyer_cabinet_c7_dev1","buyer_cabinet_c8_dev1","buyer_cabinet_c8_compat"), "Refusing to test outside isolated databases"
    with TestClient(app) as c:
        yield c


def create(c, stage="matching", version="v2"):
    r = c.post("/api/" + version + "/sessions", json={"initialStage": stage})
    assert r.status_code == 201
    assert r.headers["cache-control"] == "no-store"
    s = r.json()
    assert s["snapshot"]["revision"] == 0
    assert s["readerToken"] != s["employeeToken"]
    return s


def path(s, suffix="", version="v2"):
    return "/api/" + version + "/sessions/" + s["sessionId"] + suffix


def headers(s, employee=True):
    return {"Authorization": "Bearer " + s["employeeToken" if employee else "readerToken"]}


def get(c, s):
    r = c.get(path(s), headers=headers(s, False))
    assert r.status_code == 200
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def mutate(c, s, method, suffix, rev, **fields):
    return c.request(method, path(s, suffix), headers=headers(s), json={"expectedRevision": rev, **fields})


def good(r):
    assert r.status_code == 200, (r.status_code, r.text[:500])
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def error(r, status, code=None):
    assert r.status_code == status, (r.status_code, r.text[:500])
    assert r.headers["cache-control"] == "no-store"
    if code:
        assert r.json()["detail"]["code"] == code


def check_rows(snap):
    v = snap["view"]
    matched = []
    ids = set()
    for row in v["items"]:
        assert row["id"] not in ids
        ids.add(row["id"])
        if row["status"] == "matched":
            assert row["supplierName"] and row["supplierSku"]
            assert row["lineTotalKopecks"] == row["quantity"] * row["unitPriceKopecks"]
            matched.append(row)
        else:
            assert all(row[k] is None for k in ("supplierName", "supplierSku", "unitPriceKopecks", "lineTotalKopecks", "shippingEta"))
    total = sum(i["lineTotalKopecks"] for i in matched) if matched else None
    assert (v["matched"], v["pending"], v["count"], v["totalKopecks"]) == (len(matched), len(ids)-len(matched), len(ids), total)
    assert [s["id"] for s in snap["stages"]] == STAGES
    assert [e["revision"] for e in snap["history"]] == list(range(snap["revision"]+1))
    assert snap["history"][-1]["stage"] == snap["stage"]
    assert snap["payer"] == SOURCE["payer"]
    return matched, total


def pdf(c, s):
    r = c.get(path(s, "/invoice"), headers=headers(s, False))
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/pdf"
    assert r.headers["cache-control"] == "no-store"
    return r


def normalize(t):
    return re.sub(r"\s+", " ", t).strip()


def money(k):
    return f"{k//100:,}".replace(",", " ") + f",{k%100:02}"


def extract_and_compare(data, snap):
    parsed = PdfReader(io.BytesIO(data))
    content = normalize(" ".join(p.extract_text() for p in parsed.pages))
    assert "Не для оплаты" in content
    assert snap["invoice"]["number"] in content
    payer = snap["payer"]
    for key in ("name", "inn", "kpp", "address", "email"):
        assert normalize(payer[key]) in content, key
    lines, total = check_rows(snap)
    assert "Итого: " + money(total) + " ₽" in content
    # Layout wrapping may split long words; use whitespace-insensitive comparisons
    # for text cells, but require the exact independent arithmetic in the text layer.
    compact = re.sub(r"\s+", "", content)
    cursor = 0
    for item in lines:
        # Exact row order and ownership, not independent search of repeated values.
        row_text = (
            str(item["id"]) + item["clientName"] + item["supplierName"] + item["supplierSku"]
            + str(item["quantity"]) + item["unit"] + money(item["unitPriceKopecks"])
            + money(item["lineTotalKopecks"]) + (item["shippingEta"] or "Не определён")
        )
        row_text = re.sub(r"\s+", "", row_text)
        found = compact.find(row_text, cursor)
        assert found >= 0, ("PDF row differs", item["id"])
        cursor = found + len(row_text)
    assert f"Включено позиций: {len(lines)}." in content
    assert f"Не включено (ожидают подбора): {snap['view']['pending']}." in content
    return len(parsed.pages)


def offer(name="Поставщик: товар", sku="ПРОБА-01", price=12345, eta="2 рабочих дня после оплаты"):
    return dict(supplierName=name, supplierSku=sku, unitPriceKopecks=price, shippingEta=eta)


def test_default_and_legacy_cross_version(client):
    a = create(client)
    snap = a["snapshot"]
    lines, total = check_rows(snap)
    assert (len(lines), total, snap["view"]["count"]) == (9, 13178600, 10)
    assert snap["view"]["items"] == [dict(i, sourceId=i["id"]) for i in SOURCE["items"]]
    assert snap["invoice"]["status"] == "preliminary"
    r = pdf(client, a)
    assert len(r.content) == 79481 and hashlib.sha256(r.content).hexdigest() == PDF_SHA
    assert 'filename="invoice-demo.pdf"' in r.headers["content-disposition"]
    old = create(client, version="v1")
    assert old["snapshot"]["stage"] == "matching"
    assert len(old["snapshot"]["stages"]) == 7
    error(client.get(path(a, version="v1"), headers=headers(a)), 401, "INVALID_CAPABILITY")
    error(client.get(path(old), headers=headers(old)), 401, "INVALID_CAPABILITY")
    error(client.post(path(old, "/advance"), headers=headers(old), json={"expectedRevision":0}), 401)
    error(client.get(path(a, "/invoice", version="v1"), headers=headers(a)), 401)
    error(client.post(BASE + "/sessions", json={"initialStage":"offer"}), 422)


def test_received_selection_only_unchanged_survivors(client):
    s = create(client, "received")
    snap = get(client, s)
    assert snap["view"]["totalKopecks"] is None and snap["view"]["matched"] == 0
    error(client.get(path(s, "/invoice"), headers=headers(s)), 409, "INVOICE_UNAVAILABLE")
    error(mutate(client,s,"PATCH","/items/1",0,offer=offer()),409,"OFFER_NOT_ALLOWED")
    edited = good(mutate(client,s,"PATCH","/items/1",0,quantity=9))
    assert edited["history"][-1]["type"] == "item_updated"
    deleted = good(client.delete(path(s,"/items/2"), headers=headers(s),params={"expectedRevision":1}))
    assert deleted["history"][-1]["type"] == "item_removed"
    added = good(mutate(client,s,"POST","/items",2,clientName="Новая позиция",quantity=4,unit="шт."))
    assert added["view"]["items"][-1]["id"] == 11
    snap = good(mutate(client,s,"POST","/advance",3))
    assert snap["stage"] == "matching"
    items = {i["id"]:i for i in snap["view"]["items"]}
    assert set(items) == {1,3,4,5,6,7,8,9,10,11}
    assert items[1]["quantity"] == 9 and items[1]["status"] == "pending"
    assert items[11]["sourceId"] is None and items[11]["status"] == "pending"
    assert snap["history"][-1]["details"]["importedOfferItemIds"] == list(range(3,10))
    assert (snap["view"]["matched"], snap["view"]["pending"]) == (7,3)
    assert snap["invoice"]["status"] == "unavailable"
    check_rows(snap)


def test_edit_clear_delete_noop_and_validation(client):
    s = create(client)
    before = get(client,s)
    same = good(mutate(client,s,"PATCH","/items/1",0,quantity=SOURCE["items"][0]["quantity"]))
    assert same == before
    for fields in ({"quantity":0},{"quantity":True},{"quantity":1.5},{"clientName":None},{"clientName":" "},{"unit":"x"*41},{"lineTotalKopecks":100},{"offer":{"supplierName":"x","supplierSku":"y","unitPriceKopecks":-1}}):
        error(mutate(client,s,"PATCH","/items/1",0,**fields),422)
    error(mutate(client,s,"PATCH","/items/1",0,clientName="bad\x00"),422)
    error(mutate(client,s,"PATCH","/items/1",0,quantity=1_000_000,offer=offer(price=100_000_000_000)),422,"AMOUNT_LIMIT")
    assert get(client,s)==before
    snap = good(mutate(client,s,"PATCH","/items/1",0,quantity=16))
    assert snap["view"]["totalKopecks"] == 13178600+SOURCE["items"][0]["lineTotalKopecks"]
    assert snap["invoice"]["status"] == "unavailable"
    error(client.get(path(s,"/invoice"),headers=headers(s)),409)
    error(mutate(client,s,"PATCH","/items/1",0,quantity=1),409,"STALE_REVISION")
    snap=good(mutate(client,s,"POST","/items",1,clientName="Новое изделие",quantity=3,unit="шт."))
    iid=snap["view"]["items"][-1]["id"]
    snap=good(mutate(client,s,"PATCH",f"/items/{iid}",2,offer=offer(price=12345)))
    assert snap["view"]["items"][-1]["lineTotalKopecks"]==37035
    snap=good(mutate(client,s,"PATCH",f"/items/{iid}",3,offer=None))
    assert snap["view"]["items"][-1]["unitPriceKopecks"] is None
    snap=good(client.delete(path(s,f"/items/{iid}"),headers=headers(s),params={"expectedRevision":4}))
    snap=good(mutate(client,s,"POST","/items",5,clientName="Другая позиция",quantity=1,unit="м"))
    assert snap["view"]["items"][-1]["id"]==iid+1
    assert snap["revision"]==6 and len(snap["history"])==7
    check_rows(snap)


def test_issue_revoke_reissue_paid_lock_and_preserved_bytes(client):
    s=create(client)
    snap=good(mutate(client,s,"PATCH","/items/1",0,quantity=3,offer=offer("Клапан поставщика","НОВЫЙ-001",123456,"4 дня")))
    snap=good(mutate(client,s,"POST","/items",1,clientName="Позиция покупателя 77",quantity=7,unit="шт."))
    iid=snap["view"]["items"][-1]["id"]
    snap=good(mutate(client,s,"PATCH",f"/items/{iid}",2,offer=offer("Предложение поставщика 77","АРТ-77",34567,"5 дней")))
    lines,total=check_rows(snap)
    issued=good(mutate(client,s,"POST","/advance",3))
    assert issued["stage"]=="invoiced" and issued["revision"]==4
    assert issued["history"][-1]["type"]=="invoice_issued"
    assert issued["invoice"]["totalKopecks"]==total
    first=pdf(client,s)
    assert first.content==pdf(client,s).content
    assert hashlib.sha256(first.content).hexdigest()==issued["invoice"]["sha256"]
    assert hashlib.sha256(first.content).hexdigest()!=PDF_SHA
    assert issued["invoice"]["filename"] in first.headers["content-disposition"]
    assert extract_and_compare(first.content,issued)>=1
    first_id=issued["invoice"]["documentId"]
    error(mutate(client,s,"PATCH","/items/1",4,quantity=4),409,"ITEMS_LOCKED")
    error(mutate(client,s,"POST","/advance",4),409,"CONFIRMATION_REQUIRED")
    error(mutate(client,s,"POST","/invoice/cancel",4),409,"CONFIRMATION_REQUIRED")
    cancelled=good(mutate(client,s,"POST","/invoice/cancel",4,confirmed=True))
    assert cancelled["stage"]=="matching" and cancelled["invoice"]["status"]=="unavailable"
    assert cancelled["documents"][0]["cancelledAt"] and cancelled["documents"][0]["documentId"]==first_id
    error(client.get(path(s,"/invoice"),headers=headers(s)),409,"INVOICE_UNAVAILABLE")
    snap=good(mutate(client,s,"PATCH",f"/items/{iid}",5,quantity=8))
    second=good(mutate(client,s,"POST","/advance",6))
    assert second["invoice"]["documentId"] != first_id and second["invoice"]["number"] != issued["invoice"]["number"]
    r=pdf(client,s)
    assert extract_and_compare(r.content,second)>=1
    assert second["invoice"]["totalKopecks"]==total+34567
    with engine().connect() as conn:
        docs=conn.execute(select(v2_invoices).where(v2_invoices.c.session_id==UUID(s["sessionId"])).order_by(v2_invoices.c.revision)).mappings().all()
        assert len(docs)==2
        assert docs[0]["pdf"]==first.content and docs[0]["lines"]==lines and docs[0]["cancelled_at"] is not None
        assert docs[1]["pdf"]==r.content and docs[1]["cancelled_at"] is None
    paid=good(mutate(client,s,"POST","/advance",7,confirmed=True))
    assert paid["view"]["paidKopecks"]==total+34567
    error(mutate(client,s,"POST","/invoice/cancel",8,confirmed=True),409,"INVOICE_NOT_CANCELLABLE")
    error(mutate(client,s,"POST","/items",8,clientName="Нельзя",quantity=1,unit="шт."),409,"ITEMS_LOCKED")
    preparing=good(mutate(client,s,"POST","/advance",8))
    assert preparing["view"]["fulfillmentStatus"]=="preparing"
    error(mutate(client,s,"POST","/advance",9),409,"CONFIRMATION_REQUIRED")
    shipped=good(mutate(client,s,"POST","/advance",9,confirmed=True))
    assert shipped["stage"]=="shipped" and shipped["view"]["fulfillmentStatus"]=="shipped"
    assert shipped["view"]["paidKopecks"]==second["invoice"]["totalKopecks"]
    assert shipped["view"]["pending"]==1
    assert pdf(client,s).content==r.content
    error(mutate(client,s,"POST","/advance",10,confirmed=True),409,"TERMINAL_STAGE")
    assert get(client,s)==shipped
    check_rows(shipped)


def test_empty_zero_and_full_lifecycle(client):
    s=create(client,"received")
    snap=get(client,s)
    for i in range(1,11):
        snap=good(client.delete(path(s,f"/items/{i}"),headers=headers(s),params={"expectedRevision":snap["revision"]}))
    assert snap["view"]["items"]==[] and snap["view"]["totalKopecks"] is None
    snap=good(mutate(client,s,"POST","/advance",10))
    error(mutate(client,s,"POST","/advance",11),409,"NO_MATCHED_ITEMS")
    snap=good(mutate(client,s,"POST","/items",11,clientName="Нулевая цена указана явно",quantity=1,unit="шт."))
    iid=snap["view"]["items"][0]["id"]
    error(mutate(client,s,"POST","/advance",12),409,"NO_MATCHED_ITEMS")
    snap=good(mutate(client,s,"PATCH",f"/items/{iid}",12,offer=offer(price=0)))
    assert snap["view"]["totalKopecks"]==0
    snap=good(mutate(client,s,"POST","/advance",13))
    assert snap["invoice"]["totalKopecks"]==0
    assert extract_and_compare(pdf(client,s).content,snap)>=1
    for rev,stage in [(14,"paid"),(15,"preparing"),(16,"shipped")]:
        snap=good(mutate(client,s,"POST","/advance",rev,confirmed=True))
        assert snap["stage"]==stage and snap["view"]["paidKopecks"]==0
    assert snap["revision"]==17


def test_auth_isolation_and_expiry(client):
    a,b=create(client),create(client)
    base_b=get(client,b)
    error(client.patch(path(a,"/items/1"),headers=headers(a,False),json={"expectedRevision":0,"quantity":1}),403,"READ_ONLY")
    error(client.patch(path(a,"/items/1"),headers=headers(b),json={"expectedRevision":0,"quantity":1}),401)
    error(client.get(path(a,"/invoice"),headers=headers(b)),401)
    error(client.get(path(a)),401)
    good(mutate(client,a,"PATCH","/items/1",0,quantity=1))
    assert get(client,b)==base_b
    issue=good(mutate(client,a,"POST","/advance",1))
    assert issue["invoice"]["status"]=="issued"
    with engine().begin() as conn:
        conn.execute(update(sessions).where(sessions.c.id==UUID(a["sessionId"])).values(expires_at=datetime.now(timezone.utc)-timedelta(seconds=1)))
    error(client.get(path(a),headers=headers(a)),401)
    error(client.get(path(a,"/invoice"),headers=headers(a)),401)
    create(client)
    with engine().connect() as conn:
        sid=UUID(a["sessionId"])
        for table in (v2_items,v2_events,v2_invoices):
            assert conn.scalar(select(func.count()).select_from(table).where(table.c.session_id==sid))==0
    assert get(client,b)==base_b


def test_concurrent_edit_issue_one_winner(client):
    s=create(client)
    barrier=Barrier(2)
    def run_op(i):
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            if i==0:
                return mutate(c,s,"PATCH","/items/1",0,quantity=12)
            return mutate(c,s,"POST","/advance",0)
    with ThreadPoolExecutor(2) as pool:
        responses=list(pool.map(run_op,range(2)))
    assert sorted(r.status_code for r in responses)==[200,409]
    snap=get(client,s)
    assert snap["revision"]==1 and len(snap["history"])==2
    assert snap==next(r.json() for r in responses if r.status_code==200)
    with engine().connect() as conn:
        n=conn.scalar(select(func.count()).select_from(v2_invoices).where(v2_invoices.c.session_id==UUID(s["sessionId"])))
        assert n==(1 if snap["stage"]=="invoiced" else 0)


def test_generation_and_history_failure_roll_back(client,monkeypatch):
    from app import v2
    s=create(client)
    baseline=get(client,s)
    def fail(**kw):
        raise RuntimeError("test fault")
    with monkeypatch.context() as m:
        m.setattr(v2,"generate_invoice",fail)
        error(mutate(client,s,"POST","/advance",0),503,"INVOICE_GENERATION_FAILED")
    assert get(client,s)==baseline
    with engine().begin() as conn:
        conn.execute(text("CREATE FUNCTION c4_test_reject_issue() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type = 'invoice_issued' THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END; $$"))
        conn.execute(text("CREATE TRIGGER c4_test_reject_issue BEFORE INSERT ON v2_events FOR EACH ROW EXECUTE FUNCTION c4_test_reject_issue()"))
    try:
        error(mutate(client,s,"POST","/advance",0),503,"DATABASE_UNAVAILABLE")
        assert get(client,s)==baseline
        with engine().connect() as conn:
            assert conn.scalar(select(func.count()).select_from(v2_invoices).where(v2_invoices.c.session_id==UUID(s["sessionId"])))==0
    finally:
        with engine().begin() as conn:
            conn.execute(text("DROP TRIGGER c4_test_reject_issue ON v2_events"))
            conn.execute(text("DROP FUNCTION c4_test_reject_issue()"))
    assert good(mutate(client,s,"POST","/advance",0))["stage"]=="invoiced"


def test_multipage_pdf_and_immutable_database_payload(client):
    s=create(client)
    snap=get(client,s)
    for k in range(13):
        name=f"Товар {k:02} " + "очень длинное наименование " * 8
        supplier=f"Поставщик {k:02} " + "подробное описание предложения " * 7
        snap=good(mutate(client,s,"POST","/items",snap["revision"],clientName=name.strip(),quantity=k+2,unit="упаковка"))
        iid=snap["view"]["items"][-1]["id"]
        snap=good(mutate(client,s,"PATCH",f"/items/{iid}",snap["revision"],offer=offer(supplier.strip(),f"МНОГО-{k:02}",100123+k,"10 рабочих дней после оплаты")))
    snap=good(mutate(client,s,"POST","/advance",snap["revision"]))
    data=pdf(client,s).content
    count=extract_and_compare(data,snap)
    assert count>=3
    assert hashlib.sha256(data).hexdigest()==snap["invoice"]["sha256"]
    evidence=ROOT/".local"/("c8-regression-v2-pdf" if "buyer_cabinet_c8_" in make_url(os.environ["DATABASE_URL"]).database else "c4-pdf-evidence")
    evidence.mkdir(parents=True,exist_ok=True)
    (evidence/"multipage.pdf").write_bytes(data)
    (evidence/"multipage-extracted.txt").write_text("\n".join(p.extract_text() for p in PdfReader(io.BytesIO(data)).pages),encoding="utf-8")
    document=pdfium.PdfDocument(data)
    assert len(document)==count
    for idx in (0,count//2,count-1):
        page=document[idx]
        bitmap=page.render(scale=1.25)
        bitmap.to_pil().save(evidence/f"page-{idx+1}.png")
        bitmap.close()
        page.close()
    document.close()
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(v2_invoices).where(v2_invoices.c.id==UUID(snap["invoice"]["documentId"])).values(total_kopecks=1))
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(v2_events).where(v2_events.c.session_id==UUID(s["sessionId"]),v2_events.c.revision==0).values(details={}))
    assert pdf(client,s).content==data

def test_cross_version_capacity(client):
    # Test-owned filler rows: exercise actual admission in both API versions.
    from uuid import uuid4
    from app.db import history
    ids=[]
    now=datetime.now(timezone.utc)
    with engine().begin() as conn:
        existing=conn.scalar(select(func.count()).select_from(sessions))
        assert existing<499
        rows=[]
        for _ in range(499-existing):
            sid=uuid4(); ids.append(sid)
            rows.append(dict(id=sid,order_number="853933",reader_hash=hashlib.sha256((str(sid)+"r").encode()).hexdigest(),
                employee_hash=hashlib.sha256((str(sid)+"e").encode()).hexdigest(),stage="received",revision=0,expires_at=now+timedelta(hours=24)))
        conn.execute(insert(sessions),rows)
        conn.execute(insert(history),[dict(session_id=sid,revision=0,stage="received",at=now) for sid in ids])
    barrier=Barrier(2)
    def request(version):
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            return c.post(f"/api/{version}/sessions",json={"initialStage":"matching"})
    try:
        with ThreadPoolExecutor(2) as pool:
            results=list(pool.map(request,("v1","v2")))
        assert sorted(r.status_code for r in results)==[201,429]
        success=next(r.json() for r in results if r.status_code==201)
        ids.append(UUID(success["sessionId"]))
        error(next(r for r in results if r.status_code==429),429,"SESSION_CAPACITY")
        with engine().begin() as conn:
            assert conn.scalar(select(func.count()).select_from(sessions))==500
            conn.execute(update(sessions).where(sessions.c.id==ids[0]).values(expires_at=now-timedelta(seconds=1)))
        replacement=create(client)
        ids.append(UUID(replacement["sessionId"]))
        with engine().connect() as conn:
            assert conn.scalar(select(func.count()).select_from(sessions))==500
    finally:
        with engine().begin() as conn:
            conn.execute(delete(sessions).where(sessions.c.id.in_(ids)))


def test_row_limit_and_stable_ids(client):
    s=create(client)
    snap=get(client,s)
    for n in range(90):
        snap=good(mutate(client,s,"POST","/items",snap["revision"],clientName=f"Дополнение {n+1}",quantity=1,unit="шт."))
    assert snap["view"]["count"]==100
    assert snap["revision"]==90
    error(mutate(client,s,"POST","/items",90,clientName="Лишняя позиция",quantity=1,unit="шт."),409,"ITEM_LIMIT")
    assert get(client,s)==snap
    last=snap["view"]["items"][-1]["id"]
    snap=good(client.delete(path(s,f"/items/{last}"),headers=headers(s),params={"expectedRevision":90}))
    snap=good(mutate(client,s,"POST","/items",91,clientName="Замена",quantity=1,unit="шт."))
    assert snap["view"]["items"][-1]["id"]==last+1
    assert snap["view"]["count"]==100
