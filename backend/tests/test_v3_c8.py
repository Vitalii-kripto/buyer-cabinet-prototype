"""C8 real database acceptance; isolated test DB only."""
import base64
import hashlib
import io
import os
import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime,timedelta
from threading import Barrier
from pathlib import Path
from uuid import UUID
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select,func,text,update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError
from pypdf import PdfReader
import pypdfium2 as pdfium

from app.db import engine,sessions,stock,batches,selected_invoices,selected_parts,movements,warehouse_events
from app.main import app
from app import v3
from app.domain import DomainError
from test_v3 import create,get,path,headers,cmd,ok,error,select_item,allocation,invariant,download,issue,SOURCE
from test_v3_c7 import verify_grid

ROOT=Path(__file__).resolve().parents[1]
STORES=("fast","regional","long")
NAMES=dict(zip(STORES,("Основной склад","Региональный склад","Удалённый склад"),strict=True))
TOTALS=dict(zip(STORES,(6584400,6594200,500000),strict=True))
GROUPS=dict(zip(STORES,(list(range(1,8)),[8,9],[10]),strict=True))

@pytest.fixture
def client():
    u=make_url(os.environ["DATABASE_URL"])
    assert (u.host,u.port)==("127.0.0.1",55432) and u.database in ("buyer_cabinet_test","buyer_cabinet_c8_dev1","buyer_cabinet_c8_compat")
    with engine().connect() as conn:
        if not v3.selection_available(conn):
            pytest.skip("selected-invoice cases require migration 0005")
    with TestClient(app) as c:
        yield c

def keys(snap):
    return [dict(productId=i["id"],warehouseId=a["warehouseId"])
            for i in snap["view"]["items"] for a in i["allocations"] if a["draft"]]

def selected(c,s,snap,items):
    return cmd(c,s,snap,"/invoices/selection",items=items)

def act(c,s,snap,d,action,**fields):
    return cmd(c,s,snap,"/invoices/"+d["documentId"]+"/action",action=action,confirmed=True,**fields)

def verify_pdf(c,s,snap,d,save=False):
    data=download(c,s,d)
    assert hashlib.sha256(data).hexdigest()==d["sha256"]
    response=ok(c.get(path(s,"/invoices/"+d["documentId"]),headers=headers(s,False),params={"transport":"json"}))
    assert base64.b64decode(response["contentBase64"])==data
    pages=PdfReader(io.BytesIO(data)).pages
    content=re.sub(r"\s+"," "," ".join(p.extract_text() for p in pages))
    compact=re.sub(r"\s+","",content)
    def money(k):return f"{k//100:,}".replace(","," ")+f",{k%100:02}"
    assert d["number"] in content and "Один счёт, одна оплата" in content and "Не для оплаты" in content and "Склад" in content
    assert "Итого: "+money(d["totalKopecks"])+" ₽" in content
    for k in ("name","inn","kpp","address","email"):assert snap["payer"][k] in content
    names={w["id"]:w["name"] for w in snap["warehouses"]}
    cursor=0
    for i in d["lines"]:
        expected=str(i["id"])+i["clientName"]+i["supplierName"]+i["supplierSku"]+str(i["quantity"])+i["unit"]+money(i["unitPriceKopecks"])+money(i["lineTotalKopecks"])+names[i["warehouseId"]]+i["shippingEta"]
        expected=re.sub(r"\s+","",expected)
        found=compact.find(expected,cursor)
        assert found>=0,(i["id"],i["warehouseId"])
        cursor=found+len(expected)
    if save:
        folder=ROOT/".local"/"c8-pdf-evidence";folder.mkdir(exist_ok=True)
        (folder/"combined.pdf").write_bytes(data)
        pdf=pdfium.PdfDocument(data)
        for n in range(len(pdf)):
            p=pdf[n];bm=p.render(scale=1.25);bm.to_pil().save(folder/f"combined-{n+1}.png");bm.close();p.close()
        pdf.close()
    return data

def actual_date(p,days):
    d=datetime.fromisoformat(p["paidAt"]).date()
    for _ in range(days):
        d+=timedelta(days=1)
        while d.weekday()>4:d+=timedelta(days=1)
    return d.isoformat()

@pytest.mark.parametrize("order",[("fast","regional","long"),("long","regional","fast")])
def test_all_ten_single_pdf_one_payment_independent_shipments(client,order):
    c=client;s=create(c);snap=s["snapshot"]
    assert snap["invoiceSelectionAvailable"] is True
    snap=ok(select_item(c,s,snap,10,4,[("long",4)]))
    snap=ok(selected(c,s,snap,list(reversed(keys(snap)))))
    assert len(snap["documents"])==1
    d=snap["documents"][0]
    assert d["warehouseId"] is None and d["stage"]=="invoiced" and d["totalKopecks"]==13678600
    assert [p["warehouseId"] for p in d["parts"]]==list(STORES)
    assert [p["totalKopecks"] for p in d["parts"]]==list(TOTALS.values())
    assert [i["id"] for i in d["lines"]]==list(range(1,11))
    for i in d["lines"]:
        assert i["shippingEta"]==(SOURCE["items"][i["id"]-1]["shippingEta"] or "10 рабочих дней после оплаты")
    assert snap["view"]["invoicedKopecks"]==snap["view"]["reservedKopecks"]==13678600
    assert snap["view"]["paidKopecks"]==0
    assert snap["history"][-1]["type"]=="selected_invoice_issued"
    assert snap["history"][-1]["details"]==dict(documentId=d["documentId"],number=d["number"],totalKopecks=13678600,lines=d["lines"],warehouseIds=list(STORES))
    data=verify_pdf(c,s,snap,d,save=True)
    with engine().connect() as conn:
        sid=UUID(s["sessionId"]);did=UUID(d["documentId"])
        assert conn.scalar(select(func.count()).select_from(selected_invoices).where(selected_invoices.c.session_id==sid))==1
        assert conn.scalar(select(func.count()).select_from(selected_parts).where(selected_parts.c.invoice_id==did))==3
        assert conn.scalar(select(func.count()).select_from(batches).where(batches.c.session_id==sid))==0
    error(act(c,s,snap,d,"pay",warehouseId="fast"),409,"INVALID_WAREHOUSE")
    error(act(c,s,snap,d,"prepare",warehouseId="fast"),409)
    snap=ok(act(c,s,snap,d,"pay"));paid=snap["documents"][0]
    assert paid["stage"]=="paid" and snap["view"]["paidKopecks"]==13678600
    assert all(p["paidAt"]==paid["paidAt"] and p["stage"]=="paid" for p in paid["parts"])
    assert [p["plannedDate"] for p in paid["parts"]]==[actual_date(paid,n) for n in (3,7,10)]
    assert paid["plannedDate"]==paid["parts"][-1]["plannedDate"]
    assert snap["history"][-1]["type"]=="selected_payment_recorded"
    error(act(c,s,snap,d,"pay"),409);error(act(c,s,snap,d,"cancel"),409)
    error(act(c,s,snap,d,"prepare"),409,"INVALID_WAREHOUSE")
    count=0;amount=0
    for w in order:
        snap=ok(act(c,s,snap,d,"prepare",warehouseId=w))
        snap=ok(act(c,s,snap,d,"ship",warehouseId=w))
        count+=len(GROUPS[w]);amount+=TOTALS[w]
        assert snap["documents"][0]["stage"]==("shipped" if count==10 else "partially_shipped")
        assert snap["view"]["fulfilledPositions"]==count and snap["view"]["shippedKopecks"]==amount
        assert snap["view"]["reservedKopecks"]==13678600-amount
        assert snap["view"]["complete"]==(count==10)
        assert snap["view"]["partial"]==(count<10)
        assert snap["view"]["paidKopecks"]==13678600 and len(snap["documents"])==1
        verify_grid(snap)
        assert download(c,s,d)==data
        error(act(c,s,snap,d,"ship",warehouseId=w),409)
    assert get(c,s)==snap and snap["documents"][0]["shippedAt"]==max(p["shippedAt"] for p in snap["documents"][0]["parts"])

def test_subset_cancel_and_legacy_active_conflicts(client):
    c=client;s=create(c);snap=s["snapshot"]
    snap=ok(select_item(c,s,snap,10,4,[("long",4)]))
    choose=[dict(productId=1,warehouseId="fast"),dict(productId=8,warehouseId="regional")]
    snap=ok(selected(c,s,snap,choose));d=snap["documents"][0];data=verify_pdf(c,s,snap,d)
    assert d["totalKopecks"]==1630400+4870000
    assert allocation(snap,2,"fast")["draft"]==SOURCE["items"][1]["quantity"]
    assert allocation(snap,9,"regional")["draft"]==SOURCE["items"][8]["quantity"]
    error(cmd(c,s,snap,"/invoices",warehouseId="fast"),409,"WAREHOUSE_BATCH_ACTIVE")
    error(selected(c,s,snap,[dict(productId=2,warehouseId="fast"),dict(productId=10,warehouseId="long")]),409,"WAREHOUSE_BATCH_ACTIVE")
    assert get(c,s)==snap
    snap=issue(c,s,snap,"long");other=snap["documents"][1]
    assert "parts" not in other
    error(act(c,s,snap,other,"pay",warehouseId="long"),409,"INVALID_WAREHOUSE")
    error(act(c,s,snap,d,"cancel",warehouseId="fast"),409)
    snap=ok(act(c,s,snap,d,"cancel"))
    assert snap["documents"][0]["stage"]=="cancelled" and snap["documents"][1]==other
    assert snap["documents"][0]["cancelledAt"] and all(p["cancelledAt"]==snap["documents"][0]["cancelledAt"] for p in snap["documents"][0]["parts"])
    assert allocation(snap,1,"fast")["reserved"]==0 and allocation(snap,8,"regional")["reserved"]==0
    assert allocation(snap,10,"long")["committed"]==4 and allocation(snap,2,"fast")["draft"]==SOURCE["items"][1]["quantity"]
    error(c.get(path(s,"/invoices/"+d["documentId"]),headers=headers(s,False)),409,"INVOICE_CANCELLED")
    with engine().connect() as conn:
        assert conn.scalar(select(selected_invoices.c.pdf).where(selected_invoices.c.id==UUID(d["documentId"])))==data
    snap=ok(select_item(c,s,snap,1,8,[("fast",8)]))
    snap=ok(selected(c,s,snap,[dict(productId=1,warehouseId="fast")]))
    new=snap["documents"][-1];assert len(new["parts"])==1 and new["documentId"]!=d["documentId"]
    verify_pdf(c,s,snap,new)
    verify_grid(snap)

def test_strict_input_auth_stale_and_race(client):
    c=client;s=create(c);other=create(c);snap=s["snapshot"]
    one=dict(productId=1,warehouseId="fast")
    for bad in ([],[one,one],[dict(one,quantity=1)],[dict(one,productId=True)],[dict(one,productId=11)]):
        error(selected(c,s,snap,bad),422)
    for bad in ([dict(productId=10,warehouseId="long")],[dict(productId=1,warehouseId="regional")]):
        error(selected(c,s,snap,bad),409,"NO_RESERVED_ITEMS")
    error(selected(c,s,snap,[dict(productId=1,warehouseId="main")]),409,"INVALID_WAREHOUSE")
    body=dict(expectedRevision=0,items=[one])
    error(c.post(path(s,"/invoices/selection"),headers=headers(s,False),json=body),403)
    error(c.post(path(s,"/invoices/selection"),headers=headers(other),json=body),401)
    assert get(c,s)==snap
    barrier=Barrier(2)
    def race(i):
        with TestClient(app) as tc:
            barrier.wait(timeout=10)
            return selected(tc,s,snap,[one]) if i==0 else cmd(tc,s,snap,"/invoices",warehouseId="fast")
    with ThreadPoolExecutor(2) as p:r=list(p.map(race,(0,1)))
    assert sorted(x.status_code for x in r)==[200,409]
    error(next(x for x in r if x.status_code==409),409,"STALE_REVISION")
    new=get(c,s);assert new["revision"]==1 and len(new["documents"])==1
    error(selected(c,s,snap,[one]),409,"STALE_REVISION")
    d=new["documents"][0]
    error(c.get(path(other,"/invoices/"+d["documentId"]),headers=headers(other)),404)
    verify_grid(new)

def test_legacy_split_same_product_selected_and_reset(client,monkeypatch):
    c=client
    with monkeypatch.context() as m:
        m.setattr(v3,"creation_stores",lambda defs:{w:defs[w] for w in ("main","remote")})
        s=create(c)
    snap=ok(select_item(c,s,s["snapshot"],1,8,[("main",4),("remote",4)]))
    snap=ok(selected(c,s,snap,[dict(productId=1,warehouseId=w) for w in ("remote","main")]))
    d=snap["documents"][0]
    assert [(i["id"],i["warehouseId"],i["quantity"]) for i in d["lines"]]==[(1,"main",4),(1,"remote",4)]
    assert d["totalKopecks"]==1630400
    assert all(i["leadBusinessDays"]==3 for i in d["lines"])
    data=verify_pdf(c,s,snap,d)
    snap=ok(act(c,s,snap,d,"pay"))
    snap=ok(act(c,s,snap,d,"prepare",warehouseId="remote"))
    snap=ok(act(c,s,snap,d,"ship",warehouseId="remote"))
    assert snap["documents"][0]["stage"]=="partially_shipped"
    assert snap["view"]["items"][0]["shippedQuantity"]==4
    new=ok(cmd(c,s,snap,"/reset",confirmed=True),201)
    assert [w["id"] for w in new["snapshot"]["warehouses"]]==list(STORES)
    prior=get(c,s);assert prior["endedAt"] and prior["view"]["reservedQuantity"]==0
    assert prior["documents"]==snap["documents"] and download(c,s,d)==data
    assert prior["movements"][:len(snap["movements"])]==snap["movements"]
    error(act(c,s,prior,d,"prepare",warehouseId="main"),409,"WORKSPACE_ENDED")

def test_pdf_and_pg_failure_rollback_and_immutable(client,monkeypatch):
    c=client;s=create(c);snap=s["snapshot"];items=keys(snap)
    def fail(**kw):raise RuntimeError("test generation failure")
    with monkeypatch.context() as m:
        m.setattr(v3,"generate_invoice",fail)
        error(selected(c,s,snap,items),503,"INVOICE_GENERATION_FAILED")
    assert get(c,s)==snap
    with engine().begin() as conn:
        conn.execute(text("CREATE FUNCTION c8_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='selected_invoice_issued' THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END; $$"))
        conn.execute(text("CREATE TRIGGER c8_test_fault BEFORE INSERT ON v3_events FOR EACH ROW EXECUTE FUNCTION c8_test_fault()"))
    try:
        error(selected(c,s,snap,items),503,"DATABASE_UNAVAILABLE")
        assert get(c,s)==snap
        with engine().connect() as conn:
            assert conn.scalar(select(func.count()).select_from(selected_invoices).where(selected_invoices.c.session_id==UUID(s["sessionId"])))==0
    finally:
        with engine().begin() as conn:
            conn.execute(text("DROP TRIGGER c8_test_fault ON v3_events"))
            conn.execute(text("DROP FUNCTION c8_test_fault()"))
    snap=ok(selected(c,s,snap,items));d=snap["documents"][0]
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(selected_invoices).where(selected_invoices.c.id==UUID(d["documentId"])).values(total_kopecks=1))
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(selected_parts).where(selected_parts.c.invoice_id==UUID(d["documentId"])).values(stage="shipped"))
    assert get(c,s)==snap
    # A real part-update failure must roll back common payment across ALL groups.
    with engine().begin() as conn:
        conn.execute(text("CREATE FUNCTION c8_test_pay_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.warehouse_id='regional' AND NEW.stage='paid' THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END; $$"))
        conn.execute(text("CREATE TRIGGER c8_test_pay_fault BEFORE UPDATE ON v3_selected_parts FOR EACH ROW EXECUTE FUNCTION c8_test_pay_fault()"))
    try:
        error(act(c,s,snap,d,"pay"),503,"DATABASE_UNAVAILABLE")
        assert get(c,s)==snap
    finally:
        with engine().begin() as conn:
            conn.execute(text("DROP TRIGGER c8_test_pay_fault ON v3_selected_parts"))
            conn.execute(text("DROP FUNCTION c8_test_pay_fault()"))
    paid=ok(act(c,s,snap,d,"pay"))
    assert paid["view"]["paidKopecks"]==13178600
    with engine().connect() as conn:
        row=conn.execute(select(sessions).where(sessions.c.id==UUID(s["sessionId"]))).mappings().one()
        state=v3.state(conn,row)
        ev=[dict(x) for x in conn.execute(select(warehouse_events).where(warehouse_events.c.session_id==row["id"]).order_by(warehouse_events.c.revision)).mappings()]
        ms=[dict(x) for x in conn.execute(select(movements).where(movements.c.session_id==row["id"]).order_by(movements.c.revision,movements.c.product_id,movements.c.warehouse_id)).mappings()]
        v3.validate_selected_history(state,ev,ms)
        bad=deepcopy(ev);bad[-1]["details"]["totalKopecks"]=1
        with pytest.raises(DomainError):v3.validate_selected_history(state,bad,ms)
        bad=deepcopy(ms);next(m for m in bad if m["type"]=="commit")["batch_id"]=None
        with pytest.raises(DomainError):v3.validate_selected_history(state,ev,bad)

def test_shipped_part_unlocks_only_its_warehouse(client):
    c=client;s=create(c);snap=s["snapshot"]
    snap=ok(selected(c,s,snap,[dict(productId=1,warehouseId="fast"),dict(productId=8,warehouseId="regional")]))
    d=snap["documents"][0]
    snap=ok(act(c,s,snap,d,"pay"))
    snap=ok(act(c,s,snap,d,"prepare",warehouseId="fast"))
    snap=ok(act(c,s,snap,d,"ship",warehouseId="fast"))
    assert snap["documents"][0]["stage"]=="partially_shipped"
    error(cmd(c,s,snap,"/invoices",warehouseId="regional"),409,"WAREHOUSE_BATCH_ACTIVE")
    # Fast part shipped, so the old per-warehouse shortcut can invoice its remaining draft
    # while regional part of the selected document is still paid and unshipped.
    snap=issue(c,s,snap,"fast");separate=snap["documents"][1]
    assert separate["warehouseId"]=="fast" and separate["totalKopecks"]==6584400-1630400
    assert [i["id"] for i in separate["lines"]]==list(range(2,8))
    assert snap["view"]["invoicedKopecks"]==6584400+4870000
    assert snap["view"]["shippedKopecks"]==1630400
    assert snap["view"]["paidKopecks"]==1630400+4870000
    verify_grid(snap)
    snap=ok(act(c,s,snap,d,"prepare",warehouseId="regional"))
    snap=ok(act(c,s,snap,d,"ship",warehouseId="regional"))
    assert snap["documents"][0]["stage"]=="shipped" and snap["documents"][1]==separate
    assert not snap["view"]["complete"] and snap["view"]["partial"]
    assert snap["view"]["shippedKopecks"]==1630400+4870000
    verify_grid(snap)
