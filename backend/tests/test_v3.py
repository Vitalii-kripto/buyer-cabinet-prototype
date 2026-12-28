"""Warehouse C5 acceptance. Only isolated test databases; no public runtime."""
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
from sqlalchemy import select, update, func, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DBAPIError

from app.db import engine, sessions, stock, batches, movements, warehouse_events
from app.main import app
from app.v3 import planned_date

ROOT = Path(__file__).resolve().parents[1]
BASE = "/api/v3"
SOURCE = json.loads((ROOT/"fixtures/order.json").read_text(encoding="utf-8"))
SEED = [(60,25),(120,80),(100,50),(80,40),(40,25),(100,60),(80,40),(40,20),(15,10),(0,30)]


@pytest.fixture
def client(monkeypatch):
    from app import v3
    monkeypatch.setattr(v3, 'creation_stores', lambda definitions: {w:definitions[w] for w in ('main','remote')})
    url=make_url(os.environ["DATABASE_URL"])
    assert (url.host,url.port)==("127.0.0.1",55432) and url.database in ("buyer_cabinet_c5_dev1","buyer_cabinet_test","buyer_cabinet_c7_dev1","buyer_cabinet_c8_dev1","buyer_cabinet_c8_compat")
    with TestClient(app) as c:
        yield c


def ok(r,status=200):
    assert r.status_code==status,(r.status_code,r.text[:500])
    assert r.headers["cache-control"]=="no-store"
    return r.json()


def error(r,status,code=None):
    assert r.status_code==status,(r.status_code,r.text[:500])
    assert r.headers["cache-control"]=="no-store"
    if code:assert r.json()["detail"]["code"]==code


def create(c,stage="matching"):
    return ok(c.post(BASE+"/sessions",json={"initialStage":stage}),201)


def path(s,suffix=""):
    return BASE+"/sessions/"+s["sessionId"]+suffix


def headers(s,employee=True):
    return {"Authorization":"Bearer "+s["employeeToken" if employee else "readerToken"]}


def get(c,s):
    return ok(c.get(path(s),headers=headers(s,False)))


def cmd(c,s,snap,suffix,method="POST",**fields):
    return c.request(method,path(s,suffix),headers=headers(s),json={"expectedRevision":snap["revision"],**fields})


def select_item(c,s,snap,pid,target,allocations=(),excluded=False):
    return cmd(c,s,snap,f"/items/{pid}/selection","PUT",targetQuantity=target,excluded=excluded,
               allocations=[dict(warehouseId=w,quantity=q) for w,q in allocations])


def issue(c,s,snap,wid):
    return ok(cmd(c,s,snap,"/invoices",warehouseId=wid))


def action(c,s,snap,did,name,confirmed=True):
    return cmd(c,s,snap,f"/invoices/{did}/action",action=name,confirmed=confirmed)


def allocation(snap,pid,wid):
    return next(a for a in snap["view"]["items"][pid-1]["allocations"] if a["warehouseId"]==wid)


def invariant(snap):
    assert snap["view"]["count"]==10
    assert [i["id"] for i in snap["view"]["items"]]==list(range(1,11))
    for item,src in zip(snap["view"]["items"],SOURCE["items"],strict=True):
        assert item["clientName"]==src["clientName"] and item["requestedQuantity"]==src["quantity"] and item["unit"]==src["unit"]
        for a in item["allocations"]:
            assert 0<=a["draft"]<=a["reserved"]<=a["onHand"]
            assert a["available"]==a["onHand"]-a["reserved"]
            assert a["reserved"]==a["draft"]+a["committed"]
            pid=item["id"]; wid=a["warehouseId"]
            seed=SEED[pid-1][wid=="remote"] if wid in ("main","remote") else sum(SEED[pid-1]) if wid==("fast" if pid<=7 else "regional" if pid<=9 else "long") else 0
            assert a["onHand"]+a["shipped"]==seed
        assert item["selectedQuantity"]<=item["targetQuantity"]
        assert item["shippedQuantity"]<=item["paidQuantity"]<=item["invoicedQuantity"]<=item["selectedQuantity"]
    for kind in ("selected","reserved","invoiced","paid","shipped"):
        expected=sum(i[kind+"Quantity"]*p["unitPriceKopecks"] for i,p in zip(snap["view"]["items"],snap["catalogue"],strict=True))
        assert snap["view"][kind+"Kopecks"]==expected
    assert [e["revision"] for e in snap["history"]]==list(range(snap["revision"]+1))
    assert snap["history"][-1]["stage"]==snap["stage"]


def download(c,s,d):
    r=c.get(path(s,"/invoices/"+d["documentId"]),headers=headers(s,False))
    assert r.status_code==200
    assert r.headers["content-type"]=="application/pdf"
    assert d["filename"] in r.headers["content-disposition"]
    assert hashlib.sha256(r.content).hexdigest()==d["sha256"]
    return r.content


def check_pdf(data,doc,store,expected,payer):
    pages=PdfReader(io.BytesIO(data)).pages
    content=re.sub(r"\s+"," "," ".join(p.extract_text() for p in pages))
    compact=re.sub(r"\s+","",content)
    assert "Не для оплаты" in content and store in content and doc["number"] in content
    for k in ("name","inn","kpp","address","email"):assert payer[k] in content
    def money(k):return f"{k//100:,}".replace(","," ")+f",{k%100:02}"
    assert "Итого: "+money(expected)+" ₽" in content
    assert doc["totalKopecks"]==expected
    cursor=0
    for i in doc["lines"]:
        row=str(i["id"])+i["clientName"]+i["supplierName"]+i["supplierSku"]+str(i["quantity"])+i["unit"]+money(i["unitPriceKopecks"])+money(i["lineTotalKopecks"])+i["shippingEta"]
        row=re.sub(r"\s+","",row)
        cursor=compact.find(row,cursor)
        assert cursor>=0,i["id"]
        cursor+=len(row)
    assert f"Плановый крайний срок отгрузки партии: {max(i['leadBusinessDays'] for i in doc['lines'])} раб. дн. после оплаты." in content
    assert "Сроки указаны по товарам." in content and "Срок: 1 раб. дн." not in content and "Срок: 5 раб. дн." not in content
    evidence=ROOT/".local"/("c8-regression-pdf" if "buyer_cabinet_c8_" in make_url(os.environ["DATABASE_URL"]).database else ("c7-pdf-evidence" if doc["warehouseId"] in ("fast","regional","long") else "c6-pdf-evidence"))
    evidence.mkdir(exist_ok=True)
    name=doc["warehouseId"]
    (evidence/(name+".pdf")).write_bytes(data)
    p=pdfium.PdfDocument(data)
    for n in range(len(p)):
        page=p[n]; bitmap=page.render(scale=1.25);bitmap.to_pil().save(evidence/f"{name}-{n+1}.png");bitmap.close();page.close()
    p.close()


def test_default_seed_isolation_and_no_source_pdf(client):
    a=create(client);b=create(client,"received")
    snap=get(client,a);invariant(snap)
    assert snap==a["snapshot"] and snap["view"]["matched"]==9
    assert snap["view"]["selectedKopecks"]==snap["view"]["reservedKopecks"]==13178600
    assert snap["view"]["invoicedKopecks"]==0 and snap["view"]["pending"]==1
    assert snap["view"]["items"][9]["supplierName"] is None
    assert all(i["shippingEta"]=="Основной склад: "+src["shippingEta"] for i,src in zip(snap["view"]["items"][:9],SOURCE["items"][:9],strict=True))
    assert snap["view"]["items"][9]["shippingEta"] is None and snap["view"]["items"][9]["unitPriceKopecks"] is None and snap["view"]["items"][9]["lineTotalKopecks"] is None
    assert snap["catalogue"][9]["supplierSku"]=="DEMO-010" and snap["catalogue"][9]["unitPriceKopecks"]==125000 and snap["catalogue"][9]["syntheticOffer"]
    for i,src in zip(snap["catalogue"][:9],SOURCE["items"][:9],strict=True):
        assert (i["supplierName"],i["supplierSku"],i["unitPriceKopecks"])==(src["supplierName"],src["supplierSku"],src["unitPriceKopecks"])
    for pid in range(1,11):
        assert allocation(snap,pid,"main")["reserved"]==(SOURCE["items"][pid-1]["quantity"] if pid<10 else 0)
        assert allocation(snap,pid,"remote")["reserved"]==0
    assert len(snap["movements"])==9
    r=client.get(path(a,"/source-invoice"),headers=headers(a,False))
    error(r,404)
    assert "sourceDocument" not in snap and not snap["view"]["invoiceAvailable"] and snap["documents"]==[]
    assert not any("/source-invoice" in p for p in client.get("/api/openapi.json").json()["paths"])
    assert get(client,b)["view"]["reservedQuantity"]==0
    error(client.get(path(a),headers=headers(b)),401)
    error(client.get(path(a).replace("/v3/","/v2/"),headers=headers(a)),401)
    error(client.get(path(a).replace("/v3/","/v1/"),headers=headers(a)),401)
    assert ok(client.get(BASE+"/health"))=={"status":"ok","database":"ok"}


def test_main_then_remote_partial_completion_and_pdf(client):
    s=create(client);snap=s["snapshot"]
    snap=issue(client,s,snap,"main");d=snap["documents"][0];did=d["documentId"]
    assert d["totalKopecks"]==13178600 and len(d["lines"])==9
    assert [(i["id"],i["shippingEta"],i["leadBusinessDays"]) for i in d["lines"]]==[(i["id"],i["shippingEta"],3 if i["id"]<=7 else 7) for i in SOURCE["items"][:9]]
    assert snap["view"]["reservedQuantity"]==102 and snap["view"]["invoicedQuantity"]==102
    assert all(allocation(snap,p,"main")["draft"]==0 for p in range(1,11))
    data=download(client,s,d);check_pdf(data,d,"Основной склад",13178600,snap["payer"])
    error(action(client,s,snap,did,"ship"),409)
    error(action(client,s,snap,did,"pay",False),409,"CONFIRMATION_REQUIRED")
    snap=ok(action(client,s,snap,did,"pay"))
    paid=snap["documents"][0]; assert paid["plannedDate"]==planned_date(datetime.fromisoformat(paid["paidAt"]),7).isoformat()
    snap=ok(action(client,s,snap,did,"prepare"));before=snap
    snap=ok(action(client,s,snap,did,"ship"));invariant(snap)
    assert snap["view"]["partial"] and not snap["view"]["complete"] and snap["view"]["fulfilledPositions"]==9
    assert snap["view"]["statusLabel"]=="Частично отгружено: 9 из 10"
    for pid in range(1,10):
        x=allocation(before,pid,"main");y=allocation(snap,pid,"main")
        assert y["onHand"]==x["onHand"]-x["reserved"] and y["available"]==x["available"] and y["reserved"]==0
    error(action(client,s,snap,did,"ship"),409)
    error(action(client,s,snap,did,"cancel"),409)
    snap=ok(select_item(client,s,snap,10,4,[("remote",4)]))
    snap=issue(client,s,snap,"remote");d2=snap["documents"][1];did2=d2["documentId"]
    assert d2["totalKopecks"]==500000 and d2["lines"][0]["id"]==10
    assert d2["lines"][0]["shippingEta"]=="10 рабочих дней после оплаты" and d2["lines"][0]["leadBusinessDays"]==10
    data2=download(client,s,d2);check_pdf(data2,d2,"Удалённый склад",500000,snap["payer"])
    assert data!=data2 and download(client,s,d)==data
    snap=ok(action(client,s,snap,did2,"pay"))
    d2p=snap["documents"][1];assert d2p["plannedDate"]==planned_date(datetime.fromisoformat(d2p["paidAt"]),10).isoformat()
    snap=ok(action(client,s,snap,did2,"prepare"));snap=ok(action(client,s,snap,did2,"ship"))
    invariant(snap)
    assert snap["view"]["complete"] and not snap["view"]["partial"] and snap["view"]["fulfilledPositions"]==10
    assert snap["view"]["paidKopecks"]==snap["view"]["shippedKopecks"]==13678600
    assert allocation(snap,10,"remote")["onHand"]==26
    assert snap==get(client,s) and download(client,s,d2)==data2


def test_split_cancel_reissue_and_no_oversell(client):
    s=create(client);snap=s["snapshot"]
    error(select_item(client,s,snap,10,4,[("main",4)]),409,"INSUFFICIENT_STOCK")
    error(select_item(client,s,snap,1,100,[("main",61),("remote",25)]),409,"INSUFFICIENT_STOCK")
    assert get(client,s)==snap
    snap=ok(select_item(client,s,snap,1,80,[("main",60),("remote",20)]))
    invariant(snap)
    assert allocation(snap,1,"main")["available"]==0
    snap=issue(client,s,snap,"main");first=snap["documents"][0]
    data=download(client,s,first)
    error(cmd(client,s,snap,"/invoices",warehouseId="main"),409,"WAREHOUSE_BATCH_ACTIVE")
    snap=issue(client,s,snap,"remote");remote=snap["documents"][1]
    assert remote["lines"][0]["quantity"]==20
    snap=ok(action(client,s,snap,first["documentId"],"cancel"))
    assert allocation(snap,1,"main")["reserved"]==0 and allocation(snap,1,"main")["available"]==60
    assert allocation(snap,1,"remote")["reserved"]==20
    error(client.get(path(s,"/invoices/"+first["documentId"]),headers=headers(s)),409,"INVOICE_CANCELLED")
    error(action(client,s,snap,first["documentId"],"cancel"),409)
    snap=ok(select_item(client,s,snap,1,80,[("main",60)]))
    snap=issue(client,s,snap,"main");new=snap["documents"][-1]
    assert new["documentId"]!=first["documentId"]
    with engine().connect() as conn:
        assert conn.scalar(select(batches.c.pdf).where(batches.c.id==UUID(first["documentId"])))==data
    invariant(snap)


def test_validation_start_exclusion_and_noop(client):
    s=create(client,"received");snap=s["snapshot"]
    error(select_item(client,s,snap,10,4,[("main",4)]),409,"INSUFFICIENT_STOCK")
    error(cmd(client,s,snap,"/invoices",warehouseId="main"),409)
    snap=ok(select_item(client,s,snap,1,8,excluded=True))
    snap=ok(cmd(client,s,snap,"/start"))
    assert snap["view"]["matched"]==8 and snap["view"]["excluded"]==1
    error(cmd(client,s,snap,"/start"),409)
    same=ok(select_item(client,s,snap,1,8,excluded=True))
    assert same==snap
    for body in ({"targetQuantity":0,"allocations":[]},{"targetQuantity":True,"allocations":[]},{"targetQuantity":1.5,"allocations":[]},{"targetQuantity":1000001,"allocations":[]},{"targetQuantity":8,"allocations":[{"warehouseId":"main","quantity":0}]},{"targetQuantity":8,"allocations":[{"warehouseId":"main","quantity":-1}]},{"targetQuantity":8,"allocations":[],"unitPriceKopecks":1},{"targetQuantity":8,"allocations":[{"warehouseId":"main","quantity":1},{"warehouseId":"main","quantity":1}]}):
        error(cmd(client,s,snap,"/items/1/selection","PUT",**body),422)
    error(select_item(client,s,snap,11,1),404)
    assert get(client,s)==snap
    for pid in range(2,11):
        snap=ok(select_item(client,s,snap,pid,SOURCE["items"][pid-1]["quantity"],excluded=True))
    assert snap["view"]["complete"] and snap["view"]["shippedQuantity"]==0
    error(cmd(client,s,snap,"/invoices",warehouseId="main"),409,"NO_RESERVED_ITEMS")


def test_revision_race_auth_and_reset(client):
    s=create(client);b=create(client);snap=s["snapshot"];other=get(client,b)
    body={"expectedRevision":0,"targetQuantity":4,"allocations":[{"warehouseId":"remote","quantity":4}]}
    error(client.put(path(s,"/items/10/selection"),headers=headers(s,False),json=body),403)
    error(client.put(path(s,"/items/10/selection"),headers=headers(b),json=body),401)
    barrier=Barrier(2)
    def race(q):
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            return select_item(c,s,snap,10,q,[("remote",q)])
    with ThreadPoolExecutor(2) as pool:rs=list(pool.map(race,(4,5)))
    assert sorted(r.status_code for r in rs)==[200,409]
    error(next(r for r in rs if r.status_code==409),409,"STALE_REVISION")
    snap=get(client,s);assert snap["revision"]==1
    assert get(client,b)==other
    snap=issue(client,s,snap,"main")
    reset=ok(cmd(client,s,snap,"/reset",confirmed=True),201)
    assert reset["snapshot"]["stage"]=="received" and reset["snapshot"]["view"]["reservedQuantity"]==0
    old=get(client,s);invariant(old)
    assert old["endedAt"] and old["view"]["reservedQuantity"]==0 and len(old["documents"])==1
    assert any(m["type"]=="reset_release" for m in old["movements"])
    error(select_item(client,s,old,1,8),409,"WORKSPACE_ENDED")
    assert get(client,b)==other
    with engine().begin() as conn:
        conn.execute(update(sessions).where(sessions.c.id==UUID(s["sessionId"])).values(expires_at=datetime.now(timezone.utc)-timedelta(seconds=1)))
    error(client.get(path(s),headers=headers(s)),401)
    create(client)
    with engine().connect() as conn:
        assert conn.scalar(select(func.count()).select_from(stock).where(stock.c.session_id==UUID(s["sessionId"])))==0
        assert conn.scalar(select(func.count()).select_from(movements).where(movements.c.session_id==UUID(s["sessionId"])))==0


def test_pdf_failure_and_database_failure_rollback(client,monkeypatch):
    from app import v3
    s=create(client);snap=s["snapshot"]
    def fail(**kw):raise RuntimeError("test")
    with monkeypatch.context() as m:
        m.setattr(v3,"generate_invoice",fail)
        error(cmd(client,s,snap,"/invoices",warehouseId="main"),503,"INVOICE_GENERATION_FAILED")
    assert get(client,s)==snap
    with engine().begin() as conn:
        conn.execute(text("CREATE FUNCTION c5_test_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='invoice_issued' THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END; $$"))
        conn.execute(text("CREATE TRIGGER c5_test_fault BEFORE INSERT ON v3_events FOR EACH ROW EXECUTE FUNCTION c5_test_fault()"))
    try:
        error(cmd(client,s,snap,"/invoices",warehouseId="main"),503,"DATABASE_UNAVAILABLE")
        assert get(client,s)==snap
    finally:
        with engine().begin() as conn:
            conn.execute(text("DROP TRIGGER c5_test_fault ON v3_events"))
            conn.execute(text("DROP FUNCTION c5_test_fault()"))
    snap=issue(client,s,snap,"main")
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(batches).where(batches.c.id==UUID(snap["documents"][0]["documentId"])).values(total_kopecks=1))
    with pytest.raises(DBAPIError):
        with engine().begin() as conn:
            conn.execute(update(stock).where(stock.c.session_id==UUID(s["sessionId"])).values(on_hand=-1))
    assert get(client,s)==snap


def test_weekdays():
    fri=datetime(2026,12,25,15,tzinfo=timezone.utc)
    assert planned_date(fri,1).isoformat()=="2026-12-28"
    assert planned_date(fri,5).isoformat()=="2027-01-01"
    assert planned_date(datetime(2026,12,26,15,tzinfo=timezone.utc),1).isoformat()=="2026-12-28"

def test_split_fulfillment_release_and_ledger(client):
    s=create(client);snap=s["snapshot"]
    snap=ok(select_item(client,s,snap,1,80,[("main",60),("remote",20)]))
    snap=ok(select_item(client,s,snap,1,75,[("main",55),("remote",20)]))
    assert allocation(snap,1,"main")["available"]==5
    assert snap["movements"][-1]["type"]=="release" and snap["movements"][-1]["quantity"]==5
    snap=issue(client,s,snap,"main")
    main=snap["documents"][0]
    snap=issue(client,s,snap,"remote")
    remote=snap["documents"][1]
    for action_name in ("pay","prepare","ship"):
        snap=ok(action(client,s,snap,main["documentId"],action_name))
    assert snap["view"]["partial"]
    assert snap["view"]["items"][0]["shippedQuantity"]==55
    assert snap["view"]["items"][0]["invoicedQuantity"]==75
    assert snap["view"]["items"][0]["remainingQuantity"]==20
    assert allocation(snap,1,"remote")["reserved"]==20
    error(select_item(client,s,snap,1,74),409,"QUANTITY_CONFLICT")
    for action_name in ("pay","prepare","ship"):
        snap=ok(action(client,s,snap,remote["documentId"],action_name))
    assert snap["view"]["items"][0]["shippedQuantity"]==75
    assert snap["view"]["fulfilledPositions"]==9
    snap=ok(select_item(client,s,snap,10,4,excluded=True))
    assert snap["view"]["complete"] and snap["view"]["fulfilledPositions"]==9
    assert "остаток исключён" in snap["view"]["statusLabel"]
    invariant(snap)
    # Replay movement chain independently from initial seed; compare final physical/reserved/draft.
    balances={(pid,w):dict(onHand=SEED[pid-1][w=="remote"],reserved=0,draft=0,available=SEED[pid-1][w=="remote"]) for pid in range(1,11) for w in ("main","remote")}
    for m in snap["movements"]:
        key=m["productId"],m["warehouseId"]; before=balances[key]
        assert m["before"]==before
        q=m["quantity"]
        changes={"reserve":(0,q,q),"release":(0,-q,-q) if m["documentId"] is None else (0,-q,0),"commit":(0,0,-q),"ship":(-q,-q,0)}
        on,res,draft=changes[m["type"]]
        after=dict(onHand=before["onHand"]+on,reserved=before["reserved"]+res,draft=before["draft"]+draft)
        after["available"]=after["onHand"]-after["reserved"]
        assert m["after"]==after
        balances[key]=after
    for key,expected in balances.items():
        assert all(allocation(snap,*key)[k]==v for k,v in expected.items())


def test_fresh_process_persisted_readback(client):
    import subprocess,sys
    s=create(client);snap=issue(client,s,s["snapshot"],"main")
    d=snap["documents"][0];data=download(client,s,d)
    # Fresh interpreter with real PostgreSQL and actual API; no listener change.
    script="""
import os,json,hashlib
from fastapi.testclient import TestClient
from app.main import app
p=json.loads(os.environ["C5_TEST_PRIVATE"])
with TestClient(app) as c:
    h={"Authorization":"Bearer "+p["reader"]}
    r=c.get(p["url"],headers=h)
    assert r.status_code==200 and r.json()==p["snapshot"]
    r=c.get(p["url"]+"/invoices/"+p["document"],headers=h)
    assert r.status_code==200 and hashlib.sha256(r.content).hexdigest()==p["sha"]
print("Exact persisted snapshot and PDF verified in independent interpreter")
"""
    private=dict(reader=s["readerToken"],url=path(s),snapshot=snap,document=d["documentId"],sha=hashlib.sha256(data).hexdigest())
    r=subprocess.run([sys.executable,"-X","utf8","-c",script],cwd=ROOT,env=dict(os.environ,C5_TEST_PRIVATE=json.dumps(private)),capture_output=True,text=True,timeout=30)
    assert r.returncode==0, "Fresh process readback failed"


def test_json_invoice_transport_preserves_pdf_and_access_controls(client):
    import base64
    s=create(client); snap=issue(client,s,s["snapshot"],"main"); d=snap["documents"][0]
    endpoint=path(s,"/invoices/"+d["documentId"])
    raw=download(client,s,d)
    for employee in (False,True):
        r=client.get(endpoint,params={"transport":"json"},headers=headers(s,employee))
        payload=ok(r)
        assert r.headers["content-type"].startswith("application/json")
        assert "content-disposition" not in r.headers
        assert payload["documentId"]==d["documentId"] and payload["filename"]==d["filename"] and payload["sha256"]==d["sha256"]
        assert base64.b64decode(payload["contentBase64"],validate=True)==raw
    error(client.get(endpoint,params={"transport":"json"}),401)
    other=create(client)
    error(client.get(endpoint,params={"transport":"json"},headers=headers(other)),401)
    ok(action(client,s,snap,d["documentId"],"cancel"))
    error(client.get(endpoint,params={"transport":"json"},headers=headers(s,False)),409,"INVOICE_CANCELLED")

@pytest.mark.parametrize("pid,target,allocations,amount",[
    (1,8,[("main",8)],1630400),
    (10,4,[("remote",4)],500000),
    (1,80,[("main",60),("remote",20)],16304000),
])
def test_received_first_manual_reservation(client,pid,target,allocations,amount):
    s=create(client,"received"); initial=s["snapshot"]
    snap=ok(select_item(client,s,initial,pid,target,allocations))
    invariant(snap)
    assert snap["stage"]=="matching" and snap["revision"]==1
    assert snap["view"]["matched"]==1 and snap["view"]["pending"]==9
    assert snap["view"]["reservedQuantity"]==sum(q for _,q in allocations)
    assert snap["view"]["reservedKopecks"]==amount
    assert snap["view"]["invoicedKopecks"]==0 and snap["documents"]==[]
    assert not snap["view"]["invoiceAvailable"]
    assert [(e["revision"],e["type"],e["stage"]) for e in snap["history"]]==[(0,"created","received"),(1,"selection_changed","matching")]
    details=snap["history"][-1]["details"]
    assert details["productId"]==pid
    assert details["before"]["targetQuantity"]==initial["view"]["items"][pid-1]["targetQuantity"]
    assert details["after"]["targetQuantity"]==target and not details["after"]["excluded"]
    assert {a["warehouseId"]:a["quantity"] for a in details["before"]["allocations"]}=={"main":0,"remote":0}
    assert {a["warehouseId"]:a["quantity"] for a in details["after"]["allocations"]}=={"main":dict(allocations).get("main",0),"remote":dict(allocations).get("remote",0)}
    assert {(m["productId"],m["warehouseId"],m["quantity"],m["revision"],m["type"]) for m in snap["movements"]}=={(pid,w,q,1,"reserve") for w,q in allocations}
    assert all(i["reservedQuantity"]==0 for i in snap["view"]["items"] if i["id"]!=pid)
    assert get(client,s)==snap
    assert ok(select_item(client,s,snap,pid,target,allocations))==snap
    error(cmd(client,s,snap,"/start"),409)
    released=ok(select_item(client,s,snap,pid,target))
    assert released["stage"]=="matching" and released["view"]["reservedQuantity"]==0


def test_received_reservation_rejections_and_empty_selection(client):
    s=create(client,"received"); initial=s["snapshot"]; other=create(client,"received")
    assert ok(select_item(client,s,initial,1,8))==initial
    error(select_item(client,s,initial,10,4,[("main",4)]),409,"INSUFFICIENT_STOCK")
    error(select_item(client,s,initial,1,8,[("main",9)]),409,"QUANTITY_CONFLICT")
    error(select_item(client,s,initial,1,80,[("main",60),("remote",26)]),409,"QUANTITY_CONFLICT")
    error(select_item(client,s,initial,1,90,[("main",60),("remote",26)]),409,"INSUFFICIENT_STOCK")
    error(select_item(client,s,initial,1,0,[("main",1)]),422)
    error(select_item(client,s,initial,1,8,[("main",8)],excluded=True),422)
    body={"expectedRevision":0,"targetQuantity":8,"allocations":[{"warehouseId":"main","quantity":8}]}
    error(client.put(path(s,"/items/1/selection"),headers=headers(s,False),json=body),403)
    error(client.put(path(s,"/items/1/selection"),headers=headers(other),json=body),401)
    assert get(client,s)==initial
    edited=ok(select_item(client,s,initial,1,9))
    assert edited["stage"]=="received" and edited["revision"]==1 and edited["movements"]==[]
    assert edited["view"]["reservedQuantity"]==0
    error(select_item(client,s,initial,1,8,[("main",8)]),409,"STALE_REVISION")
    assert get(client,s)==edited
    # Explicit exclusion remains backward compatible and explicit reserve re-includes only that item.
    excluded=ok(select_item(client,s,edited,1,9,excluded=True))
    assert excluded["stage"]=="received" and excluded["view"]["items"][0]["excluded"]
    snap=ok(select_item(client,s,excluded,1,9,[("main",9)]))
    assert snap["stage"]=="matching" and snap["revision"]==3
    assert snap["view"]["matched"]==1 and snap["view"]["reservedQuantity"]==9
    assert not snap["view"]["items"][0]["excluded"]
    assert get(client,other)==other["snapshot"]


def test_received_manual_reservation_race(client):
    s=create(client,"received"); initial=s["snapshot"]; barrier=Barrier(2)
    def race(pid):
        with TestClient(app) as c:
            barrier.wait(timeout=10)
            return select_item(c,s,initial,pid,8 if pid==1 else 4,[("main",8)] if pid==1 else [("remote",4)])
    with ThreadPoolExecutor(2) as pool:
        results=list(pool.map(race,(1,10)))
    assert sorted(r.status_code for r in results)==[200,409]
    error(next(r for r in results if r.status_code==409),409,"STALE_REVISION")
    snap=get(client,s)
    assert snap==next(r.json() for r in results if r.status_code==200)
    assert snap["revision"]==1 and snap["stage"]=="matching"
    assert snap["view"]["matched"]==1 and len(snap["movements"])==1
    invariant(snap)


def test_received_explicit_start_retains_default_import(client):
    s=create(client,"received");initial=s["snapshot"]
    snap=ok(cmd(client,s,initial,"/start"))
    assert snap["stage"]=="matching" and snap["revision"]==1
    assert snap["view"]["matched"]==9 and snap["view"]["reservedQuantity"]==102
    assert snap["view"]["reservedKopecks"]==13178600
    assert len(snap["movements"])==9
    invariant(snap)

def test_c6_source_terms_and_split_warehouses(client):
    s=create(client,"received"); snap=s["snapshot"]
    assert all(i["shippingEta"] is None for i in snap["view"]["items"])
    assert SOURCE["items"][9]["shippingEta"] is None
    snap=ok(select_item(client,s,snap,1,8,[("main",4),("remote",4)]))
    snap=ok(select_item(client,s,snap,8,10,[("main",5),("remote",5)]))
    snap=ok(select_item(client,s,snap,10,4,[("remote",4)]))
    assert snap["view"]["items"][0]["shippingEta"]=="Основной склад: 2-3 рабочих дня после оплаты; Удалённый склад: 2-3 рабочих дня после оплаты"
    assert snap["view"]["items"][9]["shippingEta"]=="Удалённый склад: 10 рабочих дней после оплаты"
    snap=issue(client,s,snap,"main")
    snap=issue(client,s,snap,"remote")
    main,remote=snap["documents"]
    assert [(i["id"],i["shippingEta"],i["leadBusinessDays"]) for i in main["lines"]]==[(1,SOURCE["items"][0]["shippingEta"],3),(8,SOURCE["items"][7]["shippingEta"],7)]
    assert [(i["id"],i["shippingEta"],i["leadBusinessDays"]) for i in remote["lines"]]==[(1,SOURCE["items"][0]["shippingEta"],3),(8,SOURCE["items"][7]["shippingEta"],7),(10,"10 рабочих дней после оплаты",10)]
    for doc,days in ((main,7),(remote,10)):
        raw=download(client,s,doc)
        snap=ok(action(client,s,snap,doc["documentId"],"pay"))
        stored=next(d for d in snap["documents"] if d["documentId"]==doc["documentId"])
        assert stored["plannedDate"]==planned_date(datetime.fromisoformat(stored["paidAt"]),days).isoformat()
        assert stored["lines"]==doc["lines"] and download(client,s,stored)==raw
    invariant(snap)


def test_c6_business_day_bounds():
    friday=datetime(2026,12,25,15,tzinfo=timezone.utc)
    assert planned_date(friday,3).isoformat()=="2026-12-30"
    assert planned_date(friday,7).isoformat()=="2027-01-05"
    assert planned_date(friday,10).isoformat()=="2027-01-08"
    from app.domain import DomainError
    for invalid in (0,-1,True,1.5,11):
        with pytest.raises(DomainError):
            planned_date(friday,invalid)

def test_c6_document_validation_rejects_mixed_or_forged_terms(client):
    from copy import deepcopy
    from app.domain import DomainError,load_order
    from app.v3 import load_catalogue,validate_document
    s=create(client)
    snap=issue(client,s,s["snapshot"],"main")
    doc=snap["documents"][0]
    snap=ok(action(client,s,snap,doc["documentId"],"pay"))
    with engine().connect() as conn:
        order=load_order(conn)
        products,stores=load_catalogue(conn,order)
        record=dict(conn.execute(select(batches).where(batches.c.id==UUID(doc["documentId"]))).mappings().one())
    validate_document(record,products,stores,order)
    old=deepcopy(record)
    for i in old["lines"]:
        i["shippingEta"]="1 раб. дн. после оплаты"
        i["leadBusinessDays"]=1
    old["planned_date"]=planned_date(old["paid_at"],1)
    validate_document(old,products,stores,order)
    for variant in ("mixed","wrong_text","wrong_lead","wrong_date","float_lead","wrong_warehouse","wrong_price","duplicate"):
        bad=deepcopy(record)
        if variant=="mixed":
            bad["lines"][0]["shippingEta"]="1 раб. дн. после оплаты"
            bad["lines"][0]["leadBusinessDays"]=1
        elif variant=="wrong_text":bad["lines"][0]["shippingEta"]="3 рабочих дня после оплаты"
        elif variant=="wrong_lead":bad["lines"][0]["leadBusinessDays"]=5
        elif variant=="wrong_date":bad["planned_date"]+=timedelta(days=1)
        elif variant=="float_lead":bad["lines"][0]["leadBusinessDays"]=3.0
        elif variant=="wrong_warehouse":bad["lines"][0]["warehouseId"]="remote"
        elif variant=="wrong_price":bad["lines"][0]["unitPriceKopecks"]+=1
        else:bad["lines"].append(deepcopy(bad["lines"][0]))
        with pytest.raises(DomainError) as e:
            validate_document(bad,products,stores,order)
        assert e.value.status==503


def test_c6_legacy_line_snapshot_payment_and_reissue(client,monkeypatch):
    # Permanent regression fixture: issue legacy line snapshots via the normal
    # transaction, then restore the production builder. Actual old-binary PDF
    # preservation is additionally checked in the separate compatibility run.
    from app import v3
    normal=v3.line
    def legacy_issue(p,w,q,order,*,legacy=None):
        return normal(p,w,q,order,legacy=True if legacy is None else legacy)
    s=create(client)
    with monkeypatch.context() as m:
        m.setattr(v3,"line",legacy_issue)
        snap=issue(client,s,s["snapshot"],"main")
    old=snap["documents"][0]
    assert all(i["shippingEta"]=="1 раб. дн. после оплаты" and i["leadBusinessDays"]==1 for i in old["lines"])
    data=download(client,s,old)
    snap=ok(select_item(client,s,snap,1,9,[("main",1)]))
    assert snap["view"]["items"][0]["shippingEta"]=="Основной склад: 2-3 рабочих дня после оплаты, 1 раб. дн. после оплаты"
    snap=ok(action(client,s,snap,old["documentId"],"pay"))
    paid=snap["documents"][0]
    assert paid["plannedDate"]==planned_date(datetime.fromisoformat(paid["paidAt"]),1).isoformat()
    assert paid["lines"]==old["lines"] and download(client,s,paid)==data
    snap=ok(action(client,s,snap,old["documentId"],"prepare"))
    snap=ok(action(client,s,snap,old["documentId"],"ship"))
    snap=issue(client,s,snap,"main")
    new=snap["documents"][1]
    assert new["lines"][0]["shippingEta"]==SOURCE["items"][0]["shippingEta"]
    assert new["lines"][0]["leadBusinessDays"]==3
    assert snap["documents"][0]["lines"]==old["lines"] and download(client,s,old)==data
    snap=ok(action(client,s,snap,new["documentId"],"cancel"))
    assert snap["view"]["items"][0]["shippingEta"]=="Основной склад: 1 раб. дн. после оплаты"
    error(client.get(path(s,"/invoices/"+new["documentId"]),headers=headers(s,False)),409,"INVOICE_CANCELLED")
    invariant(snap)
