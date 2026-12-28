"""C7 profile tests on real local PostgreSQL. No shared or cloud DB."""
from copy import deepcopy
from datetime import datetime,timedelta
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import UUID
import base64
import os
import hashlib

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from sqlalchemy.engine import make_url

from app.db import engine, sessions, stock, batches, warehouses, movements
from app.main import app
from app.domain import DomainError, load_order
from app import v3
from test_v3 import (create,get,path,headers,cmd,ok,error,issue,action,select_item,
                     allocation,invariant,download,check_pdf,SOURCE,SEED)

STORES=("fast","regional","long")
NAMES=("Основной склад","Региональный склад","Удалённый склад")
MONEY=(6584400,6594200,500000)
GROUPS=(list(range(1,8)),[8,9],[10])

@pytest.fixture
def client():
    url=make_url(os.environ["DATABASE_URL"])
    assert (url.host,url.port)==("127.0.0.1",55432)
    assert url.database in ("buyer_cabinet_test","buyer_cabinet_c7_dev1","buyer_cabinet_c8_dev1","buyer_cabinet_c8_compat")
    with TestClient(app) as c:
        yield c

@pytest.fixture
def head(client):
    with engine().connect() as conn:
        ids=set(conn.scalars(select(warehouses.c.id)))
    if ids=={"main","remote"}:
        pytest.skip("three-warehouse cases require migration 0004")
    assert ids=={"main","remote",*STORES}
    return client

def verify_grid(snap):
    assert [w["id"] for w in snap["warehouses"]]==list(STORES)
    assert [w["name"] for w in snap["warehouses"]]==list(NAMES)
    assert [w["leadBusinessDays"] for w in snap["warehouses"]]==[3,7,10]
    invariant(snap)
    for item in snap["view"]["items"]:
        pid=item["id"]
        assert [a["warehouseId"] for a in item["allocations"]]==list(STORES)
        assigned="fast" if pid<=7 else "regional" if pid<=9 else "long"
        for a in item["allocations"]:
            if a["warehouseId"]!=assigned:
                assert all(a[k]==0 for k in ("onHand","reserved","available","draft","committed","shipped"))
            else:
                assert a["onHand"]+a["shipped"]==sum(SEED[pid-1])
    # Independent arithmetic replay, using the actual profile rather than server helpers.
    balances={}
    for pid in range(1,11):
        for wid in STORES:
            n=sum(SEED[pid-1]) if pid in GROUPS[STORES.index(wid)] else 0
            balances[(pid,wid)]=dict(onHand=n,reserved=0,draft=0,available=n)
    for m in snap["movements"]:
        key=(m["productId"],m["warehouseId"]); a=balances[key]
        assert m["before"]==a
        q=m["quantity"]; kind=m["type"]
        if kind=="reset_release":
            delta=(0,-q,-a["draft"])
        elif kind=="release":
            delta=(0,-q,0 if m["documentId"] else -q)
        else:
            delta={"reserve":(0,q,q),"commit":(0,0,-q),"ship":(-q,-q,0)}[kind]
        n=dict(onHand=a["onHand"]+delta[0],reserved=a["reserved"]+delta[1],draft=a["draft"]+delta[2])
        n["available"]=n["onHand"]-n["reserved"]
        assert n==m["after"] and 0<=n["draft"]<=n["reserved"]<=n["onHand"]
        balances[key]=n
    for (pid,wid),a in balances.items():
        assert all(allocation(snap,pid,wid)[k]==val for k,val in a.items())

def test_c7_creation_matches_actual_schema(client):
    with engine().connect() as conn:
        ids=set(conn.scalars(select(warehouses.c.id)))
    s=create(client); snap=get(client,s)
    expected=list(STORES) if "fast" in ids else ["main","remote"]
    assert [w["id"] for w in snap["warehouses"]]==expected
    assert snap["view"]["reservedQuantity"]==102 and snap["view"]["reservedKopecks"]==13178600
    assert snap["documents"]==[] and not snap["view"]["invoiceAvailable"]
    invariant(snap)

@pytest.mark.parametrize("order",[(0,1,2),(2,0,1)])
def test_c7_three_independent_invoices(head,order):
    c=head;s=create(c);snap=s["snapshot"];verify_grid(snap)
    assert snap["view"]["matched"]==9 and snap["view"]["pending"]==1
    assert snap["view"]["items"][9]["shippingEta"] is None and snap["view"]["items"][9]["unitPriceKopecks"] is None
    assert [sum(allocation(snap,i,w)["reserved"] for i in range(1,11)) for w in STORES]==[90,12,0]
    assert [sum(allocation(snap,i,w)["reserved"]*snap["catalogue"][i-1]["unitPriceKopecks"] for i in range(1,11)) for w in STORES]==[6584400,6594200,0]
    snap=ok(select_item(c,s,snap,10,4,[("long",4)]));verify_grid(snap)
    assert snap["view"]["reservedKopecks"]==13678600 and snap["view"]["reservedQuantity"]==106
    docs={}
    for idx in order:
        w=STORES[idx];snap=issue(c,s,snap,w);d=snap["documents"][-1];docs[idx]=d
        assert d["warehouseId"]==w and [i["id"] for i in d["lines"]]==GROUPS[idx]
        assert d["totalKopecks"]==MONEY[idx]
        for i in d["lines"]:
            assert i["shippingEta"]==(SOURCE["items"][i["id"]-1]["shippingEta"] or "10 рабочих дней после оплаты")
            assert i["leadBusinessDays"]==[3,7,10][idx]
        data=download(c,s,d);check_pdf(data,d,NAMES[idx],MONEY[idx],snap["payer"])
        j=ok(c.get(path(s,"/invoices/"+d["documentId"]),params={"transport":"json"},headers=headers(s,False)))
        assert base64.b64decode(j["contentBase64"])==data
    assert len({d["documentId"] for d in docs.values()})==3 and len({d["sha256"] for d in docs.values()})==3
    assert snap["view"]["invoicedKopecks"]==13678600
    fulfilled=0;total=0
    for idx in order:
        d=docs[idx];did=d["documentId"]
        snap=ok(action(c,s,snap,did,"pay"))
        paid=next(x for x in snap["documents"] if x["documentId"]==did)
        date=datetime.fromisoformat(paid["paidAt"]).date()
        for _ in range([3,7,10][idx]):
            date+=timedelta(days=1)
            while date.weekday()>4:date+=timedelta(days=1)
        assert paid["plannedDate"]==date.isoformat()
        snap=ok(action(c,s,snap,did,"prepare"))
        snap=ok(action(c,s,snap,did,"ship"))
        fulfilled+=len(GROUPS[idx]);total+=MONEY[idx]
        assert snap["view"]["fulfilledPositions"]==fulfilled and snap["view"]["shippedKopecks"]==total
        assert snap["view"]["complete"]==(fulfilled==10)
        assert snap["view"]["partial"]==(fulfilled<10)
        assert all(allocation(snap,p,STORES[idx])["reserved"]==0 for p in GROUPS[idx])
        error(action(c,s,snap,did,"ship"),409)
        verify_grid(snap)
        assert hashlib.sha256(download(c,s,d)).hexdigest()==d["sha256"]
    assert snap["view"]["paidKopecks"]==13678600 and snap["view"]["reservedQuantity"]==0
    assert get(c,s)==snap

def test_c7_wrong_store_first_manual_and_start(head):
    c=head;s=create(c,"received");snap=s["snapshot"];verify_grid(snap)
    error(select_item(c,s,snap,10,4,[("remote",4)]),409,"INVALID_WAREHOUSE")
    error(select_item(c,s,snap,1,8,[("regional",8)]),409,"INSUFFICIENT_STOCK")
    error(select_item(c,s,snap,1,8,[("fast",4),("regional",4)]),409,"INSUFFICIENT_STOCK")
    error(select_item(c,s,snap,8,10,[("regional",61)]),409,"QUANTITY_CONFLICT")
    assert get(c,s)==snap
    snap=ok(select_item(c,s,snap,8,10,[("regional",10)]))
    assert snap["stage"]=="matching" and snap["revision"]==1 and snap["view"]["matched"]==1
    assert snap["view"]["reservedQuantity"]==10
    assert [a["warehouseId"] for a in snap["history"][-1]["details"]["after"]["allocations"]]==list(STORES)
    error(cmd(c,s,snap,"/invoices",warehouseId="main"),409,"INVALID_WAREHOUSE")
    assert ok(select_item(c,s,snap,8,10,[("regional",10)]))==snap
    verify_grid(snap)
    s=create(c,"received"); snap=ok(cmd(c,s,s["snapshot"],"/start"))
    assert snap["view"]["reservedQuantity"]==102 and snap["view"]["matched"]==9
    verify_grid(snap)

def test_c7_cancel_reissue_independent_stock(head):
    c=head;s=create(c);snap=issue(c,s,s["snapshot"],"regional");d=snap["documents"][0]
    raw=download(c,s,d)
    snap=issue(c,s,snap,"fast");f=snap["documents"][1]
    fast_before=[allocation(snap,p,"fast") for p in GROUPS[0]]
    snap=ok(action(c,s,snap,d["documentId"],"cancel"))
    assert all(allocation(snap,p,"regional")["reserved"]==0 for p in GROUPS[1])
    assert [allocation(snap,p,"fast") for p in GROUPS[0]]==fast_before
    error(c.get(path(s,"/invoices/"+d["documentId"]),headers=headers(s,False)),409,"INVOICE_CANCELLED")
    for p in GROUPS[1]:
        q=SOURCE["items"][p-1]["quantity"]
        snap=ok(select_item(c,s,snap,p,q,[("regional",q)]))
    snap=issue(c,s,snap,"regional");new=snap["documents"][-1]
    assert new["documentId"]!=d["documentId"] and new["totalKopecks"]==d["totalKopecks"]
    assert snap["documents"][1]==f
    with engine().connect() as conn:
        assert conn.scalar(select(batches.c.pdf).where(batches.c.id==UUID(d["documentId"])))==raw
    verify_grid(snap)

def test_c7_concurrency_and_reset(head):
    c=head;s=create(c,"received");snap=s["snapshot"];barrier=Barrier(2)
    def race(pid):
        with TestClient(app) as other:
            barrier.wait(timeout=10)
            return select_item(other,s,snap,pid,4,[("fast",4)] if pid==1 else [("long",4)])
    with ThreadPoolExecutor(2) as pool:r=list(pool.map(race,(1,10)))
    assert sorted(x.status_code for x in r)==[200,409]
    error(next(x for x in r if x.status_code==409),409,"STALE_REVISION")
    snap=get(c,s);assert snap["revision"]==1 and snap["view"]["matched"]==1
    assert len(snap["movements"])==1
    verify_grid(snap)
    replacement=ok(cmd(c,s,snap,"/reset",confirmed=True),201)
    old=get(c,s);assert old["endedAt"] and old["view"]["reservedQuantity"]==0
    verify_grid(old);verify_grid(replacement["snapshot"])
    assert replacement["snapshot"]["stage"]=="received"
    assert replacement["snapshot"]["view"]["reservedQuantity"]==0

def test_c7_legacy_reset_to_new_and_profile_guards(head,monkeypatch):
    c=head
    with monkeypatch.context() as m:
        m.setattr(v3,"creation_stores",lambda defs:{w:defs[w] for w in ("main","remote")})
        s=create(c)
    snap=s["snapshot"]
    assert [w["id"] for w in snap["warehouses"]]==["main","remote"]
    error(select_item(c,s,snap,1,8,[("fast",8)]),409,"INVALID_WAREHOUSE")
    snap=ok(select_item(c,s,snap,1,8,[("main",4),("remote",4)]))
    snap=issue(c,s,snap,"main");d=snap["documents"][0];raw=download(c,s,d)
    replacement=ok(cmd(c,s,snap,"/reset",confirmed=True),201)
    old=get(c,s);assert old["documents"]==snap["documents"] and old["endedAt"]
    assert old["view"]["reservedQuantity"]==0 and download(c,s,d)==raw
    assert [w["id"] for w in old["warehouses"]]==["main","remote"]
    verify_grid(replacement["snapshot"])
    # Validate genuine stored rows then reject corrupt profile grids and movement chain.
    new= replacement["snapshot"]
    new=ok(select_item(c,replacement,new,10,4,[("long",4)]))
    new=issue(c,replacement,new,"long")
    with engine().connect() as conn:
        row=conn.execute(select(sessions).where(sessions.c.id==UUID(replacement["sessionId"]))).mappings().one()
        state=v3.state(conn,row)
        _,defs=v3.load_catalogue(conn,load_order(conn))
        grid=dict(state["stocks"]);grid.pop((10,"long"))
        with pytest.raises(DomainError):v3.workspace_stores(defs,state["products"],grid)
        grid=dict(state["stocks"]);grid[(1,"main")]=grid[(1,"fast")]
        with pytest.raises(DomainError):v3.workspace_stores(defs,state["products"],grid)
        ms=[dict(x) for x in conn.execute(select(movements).where(movements.c.session_id==row["id"]).order_by(movements.c.revision)).mappings()]
        v3.validate_movements(state,ms,row["revision"])
        bad=deepcopy(ms);bad[0]["after"]["reserved"]+=1
        with pytest.raises(DomainError):v3.validate_movements(state,bad,row["revision"])
        with pytest.raises(DomainError):v3.validate_movements(state,ms[:-1],row["revision"])
        doc=dict(state["docs"][0]);v3.validate_document(doc,state["products"],state["stores"],state["order"])
        bad=deepcopy(doc);bad["lines"][0]["shippingEta"]="10 раб. дн. после оплаты"
        with pytest.raises(DomainError):v3.validate_document(bad,state["products"],state["stores"],state["order"])
        bad=deepcopy(doc);bad["warehouse_id"]="regional";bad["lines"][0]["warehouseId"]="regional"
        with pytest.raises(DomainError):v3.validate_document(bad,state["products"],state["stores"],state["order"])
