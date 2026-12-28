"""C5: warehouse-backed isolated order state, no shared physical stock."""
import base64
import hashlib
import secrets
from collections import defaultdict
from datetime import timedelta, timezone
from typing import Literal
from uuid import UUID, uuid4

from fastapi import APIRouter
from fastapi.responses import JSONResponse, Response
from sqlalchemy import delete, func, insert, or_, select, text, update

from .db import (engine, sessions, catalogue, warehouses, workspaces, warehouse_items,
                 stock, batches, warehouse_events, movements, selected_invoices, selected_parts)
from .domain import DomainError, MAX_SAFE, NUMBER, load_order, unavailable
from .session_common import CAPACITY, Credentials, authorized, digest, now
from .schemas import CreateSession, Health
from .schemas_v2 import Revision
from .schemas_v3 import (Selection, Issue, IssueSelected, BatchAction, Reset, SnapshotV3, SessionCreatedV3)
from .invoice_pdf import generate_invoice

router = APIRouter(prefix="/api/v3")
LEGACY_STORES = ("main","remote")
NEW_STORES = ("fast","regional","long")
DEFINITIONS = {
    "main": ("Основной склад", 1), "remote": ("Удалённый склад", 5),
    "fast": ("Основной склад", 3), "regional": ("Региональный склад", 7),
    "long": ("Удалённый склад", 10),
}


def assigned_store(pid):
    return "fast" if pid <= 7 else "regional" if pid <= 9 else "long"


def seed_quantity(product, wid):
    if wid in LEGACY_STORES:
        return product[wid + "_seed"]
    return product["main_seed"] + product["remote_seed"] if wid == assigned_store(product["id"]) else 0


def creation_stores(definitions):
    profile = NEW_STORES if all(w in definitions for w in NEW_STORES) else LEGACY_STORES
    return {w: definitions[w] for w in profile}


def workspace_stores(definitions, products, stocks):
    for profile in (LEGACY_STORES, NEW_STORES):
        if all(w in definitions for w in profile) and set(stocks) == {(pid,w) for pid in products for w in profile}:
            return {w: definitions[w] for w in profile}
    raise unavailable()


def default_store(pid, stores):
    return "main" if "main" in stores else assigned_store(pid)
ACTIVE = ("invoiced","paid","preparing")
PAID = ("paid","preparing","shipped")
SEEDS = ((60,25),(120,80),(100,50),(80,40),(40,25),(100,60),(80,40),(40,20),(15,10),(0,30))


def conflict(code, msg):
    return DomainError(409, code, msg)


def utc(dt):
    return dt.astimezone(timezone.utc) if dt else None


def planned_date(at, days):
    if type(days) is not int or not 1 <= days <= 10 or at is None:
        raise unavailable()
    date = utc(at).date()
    while days:
        date += timedelta(days=1)
        if date.weekday() < 5:
            days -= 1
    return date


def load_catalogue(conn, order):
    products = conn.execute(select(catalogue).order_by(catalogue.c.id)).mappings().all()
    stores = conn.execute(select(warehouses).order_by(warehouses.c.id)).mappings().all()
    identities = {s["id"]: (s["name"],s["lead_business_days"]) for s in stores}
    if len(products) != 10 or identities not in ({w: DEFINITIONS[w] for w in LEGACY_STORES}, DEFINITIONS):
        raise unavailable()
    for p, source, seed in zip(products, order["items"], SEEDS, strict=True):
        tenth = source["id"] == 10
        expected = (source["id"], source["clientName"], source["quantity"],
                    "Тройник ПВХ переходной DN160/110, 45°" if tenth else source["supplierName"],
                    "DEMO-010" if tenth else source["supplierSku"], source["unit"],
                    125000 if tenth else source["unitPriceKopecks"], tenth, *seed)
        actual = tuple(p[k] for k in ("id","client_name","requested_quantity","supplier_name","supplier_sku","unit","unit_price_kopecks","synthetic_offer","main_seed","remote_seed"))
        if actual != expected:
            raise unavailable()
    return {p["id"]: p for p in products}, {s["id"]:s for s in stores}


def product_view(p):
    return dict(id=p["id"], clientName=p["client_name"], requestedQuantity=p["requested_quantity"],
                supplierName=p["supplier_name"], supplierSku=p["supplier_sku"], unit=p["unit"],
                unitPriceKopecks=p["unit_price_kopecks"], syntheticOffer=p["synthetic_offer"])


def warehouse_view(w):
    return dict(id=w["id"], name=w["name"], leadBusinessDays=w["lead_business_days"])


def offer_term(order, pid):
    # Source is the pinned order, not the warehouse's historic delivery setting.
    source = next((i for i in order["items"] if i["id"] == pid), None)
    if source is None:
        raise unavailable()
    eta = source["shippingEta"]
    if pid == 10 and eta is None:
        return "10 рабочих дней после оплаты", 10
    upper = {"2-3 рабочих дня после оплаты": 3, "5-7 рабочих дней после оплаты": 7}
    if eta not in upper:
        raise unavailable()
    return eta, upper[eta]


def line(p, w, quantity, order, *, legacy=False):
    if legacy:
        days = w["lead_business_days"]
        eta = f"{days} раб. дн. после оплаты"
    else:
        eta, days = offer_term(order, p["id"])
    return dict(id=p["id"], clientName=p["client_name"], supplierName=p["supplier_name"],
                supplierSku=p["supplier_sku"], quantity=quantity, unit=p["unit"],
                unitPriceKopecks=p["unit_price_kopecks"], lineTotalKopecks=quantity*p["unit_price_kopecks"],
                shippingEta=eta, warehouseId=w["id"], leadBusinessDays=days)


def validate_document(d, products, stores, order):
    """Each persisted document must match one complete historical or current contract."""
    wid = d["warehouse_id"]
    if wid not in stores or d["payer"] != order["payer"] or not isinstance(d["lines"], list) or not d["lines"]:
        raise unavailable()
    seen = set()
    modes = {False, True} if wid in LEGACY_STORES else {False}
    for item in d["lines"]:
        if not isinstance(item, dict) or any(type(item.get(k)) is not int for k in ("id", "quantity", "unitPriceKopecks", "lineTotalKopecks", "leadBusinessDays")):
            raise unavailable()
        pid, q = item["id"], item["quantity"]
        if pid not in products or pid in seen or q <= 0 or (wid in NEW_STORES and assigned_store(pid) != wid):
            raise unavailable()
        seen.add(pid)
        modes = {legacy for legacy in modes if item == line(products[pid], stores[wid], q, order, legacy=legacy)}
        if not modes:
            raise unavailable()
    if d["total_kopecks"] != sum(i["lineTotalKopecks"] for i in d["lines"]):
        raise unavailable()
    if d["stage"] in PAID:
        if d["paid_at"] is None or d["planned_date"] != planned_date(d["paid_at"], max(i["leadBusinessDays"] for i in d["lines"])):
            raise unavailable()
    elif d["paid_at"] is not None or d["planned_date"] is not None:
        raise unavailable()



def selection_available(conn):
    # Cache only for this actual transaction; never across pooled transactions.
    tx=conn.get_transaction()
    if tx is None:
        conn.begin()
        tx=conn.get_transaction()
    key="v3_selection_capability"
    cached=conn.info.get(key)
    if cached is not None and cached[0] is tx:
        return cached[1]
    found=conn.execute(text("SELECT to_regclass('public.v3_selected_invoices') IS NOT NULL, to_regclass('public.v3_selected_parts') IS NOT NULL")).one()
    if found[0]!=found[1]:
        raise unavailable()
    conn.info[key]=(tx,bool(found[0]))
    return bool(found[0])


def read_selected(conn,sid,products,stores,order):
    headers=conn.execute(select(*(c for c in selected_invoices.c if c.name!="pdf")).where(selected_invoices.c.session_id==sid).order_by(selected_invoices.c.revision)).mappings().all()
    parts=defaultdict(list)
    for p in conn.execute(select(selected_parts).join(selected_invoices,selected_invoices.c.id==selected_parts.c.invoice_id).where(selected_invoices.c.session_id==sid)).mappings():
        parts[p["invoice_id"]].append(p)
    docs=[]
    units=[]
    for h in headers:
        if h["payer"]!=order["payer"] or not isinstance(h["lines"],list) or not 1<=len(h["lines"])<=30:
            raise unavailable()
        groups=defaultdict(list)
        seen=set()
        for item in h["lines"]:
            if not isinstance(item,dict) or any(type(item.get(k)) is not int for k in ("id","quantity","unitPriceKopecks","lineTotalKopecks","leadBusinessDays")):
                raise unavailable()
            pid,wid,q=item["id"],item.get("warehouseId"),item["quantity"]
            if pid not in products or wid not in stores or q<=0 or (pid,wid) in seen or (wid in NEW_STORES and assigned_store(pid)!=wid):
                raise unavailable()
            if item!=line(products[pid],stores[wid],q,order):
                raise unavailable()
            seen.add((pid,wid))
            groups[wid].append(item)
        ordered=[i for w in stores for i in sorted(groups.get(w,[]),key=lambda i:i["id"])]
        if h["lines"]!=ordered or h["total_kopecks"]!=sum(i["lineTotalKopecks"] for i in ordered):
            raise unavailable()
        if h["paid_at"] and h["cancelled_at"] or any(dt is not None and dt<h["issued_at"] for dt in (h["paid_at"],h["cancelled_at"])):
            raise unavailable()
        by_w={p["warehouse_id"]:p for p in parts[h["id"]]}
        if set(by_w)!=set(groups):
            raise unavailable()
        group_views=[]
        for wid in stores:
            if wid not in by_w:
                continue
            p=by_w[wid]
            st=p["stage"]
            paid=h["paid_at"]; cancelled=h["cancelled_at"]
            if p["paid_at"]!=paid or p["cancelled_at"]!=cancelled:
                raise unavailable()
            if cancelled:
                valid=st=="cancelled"
            elif paid:
                valid=st in PAID and p["planned_date"]==planned_date(paid,max(i["leadBusinessDays"] for i in groups[wid]))
            else:
                valid=st=="invoiced"
            if not valid or (not paid and p["planned_date"] is not None):
                raise unavailable()
            prep,ship=p["preparing_at"],p["shipped_at"]
            if (prep is not None)!=(st in ("preparing","shipped")) or (ship is not None)!=(st=="shipped"):
                raise unavailable()
            if prep and (not paid or prep<paid) or ship and (not prep or ship<prep):
                raise unavailable()
            u=dict(p, id=h["id"], lines=groups[wid], total_kopecks=sum(i["lineTotalKopecks"] for i in groups[wid]))
            group_views.append(u)
            units.append(u)
        stages=[p["stage"] for p in group_views]
        st=("cancelled" if h["cancelled_at"] else "invoiced" if not h["paid_at"] else
            "shipped" if all(x=="shipped" for x in stages) else "partially_shipped" if "shipped" in stages else
            "preparing" if "preparing" in stages else "paid")
        docs.append(dict(h,warehouse_id=None,stage=st,parts=group_views,
                         preparing_at=min((p["preparing_at"] for p in group_views if p["preparing_at"]),default=None),
                         shipped_at=max(p["shipped_at"] for p in group_views) if st=="shipped" else None,
                         planned_date=max((p["planned_date"] for p in group_views if p["planned_date"]),default=None)))
    return docs,units


def part_view(p):
    return dict(warehouseId=p["warehouse_id"],stage=p["stage"],paidAt=utc(p["paid_at"]),
                preparingAt=utc(p["preparing_at"]),shippedAt=utc(p["shipped_at"]),cancelledAt=utc(p["cancelled_at"]),
                plannedDate=p["planned_date"],totalKopecks=p["total_kopecks"])


def validate_document_identities(conn,docs,units,available):
    for field in ("id","number","revision"):
        if len({d[field] for d in docs})!=len(docs):
            raise unavailable()
    # Legacy and selected identities must also be disjoint across workspaces.
    if available and docs:
        legacy=[d for d in docs if d["warehouse_id"] is not None]
        combined=[d for d in docs if d["warehouse_id"] is None]
        for own,other in ((legacy,selected_invoices),(combined,batches)):
            if own and conn.execute(select(other.c.id).where(or_(other.c.id.in_([d["id"] for d in own]),other.c.number.in_([d["number"] for d in own]))).limit(1)).first():
                raise unavailable()
    active=[u["warehouse_id"] for u in units if u["stage"] in ACTIVE]
    if len(active)!=len(set(active)):
        raise unavailable()


def state(conn, row):
    sid = row["id"]
    order = load_order(conn)
    products, stores = load_catalogue(conn, order)
    workspace = conn.execute(select(workspaces).where(workspaces.c.session_id==sid)).mappings().one_or_none()
    targets = {r["product_id"]:r for r in conn.execute(select(warehouse_items).where(warehouse_items.c.session_id==sid)).mappings()}
    stocks = {(r["product_id"],r["warehouse_id"]):r for r in conn.execute(select(stock).where(stock.c.session_id==sid)).mappings()}
    docs = conn.execute(select(*(c for c in batches.c if c.name!="pdf")).where(batches.c.session_id==sid).order_by(batches.c.revision)).mappings().all()
    if not workspace or set(targets)!=set(products):
        raise unavailable()
    stores = workspace_stores(stores, products, stocks)
    if row["workflow_version"]!=3 or row["order_number"]!=NUMBER:
        raise unavailable()
    for d in docs:
        validate_document(d, products, stores, order)
    available=selection_available(conn)
    units=list(docs)
    if available:
        selected, parts=read_selected(conn,sid,products,stores,order)
        docs=sorted([*docs,*selected],key=lambda d:d["revision"])
        units.extend(parts)
    validate_document_identities(conn,docs,units,available)
    committed, shipped, paid, invoiced = (defaultdict(int) for _ in range(4))
    for d in units:
        for item in d["lines"]:
            pid=item["id"]; wid=d["warehouse_id"]; q=item["quantity"]
            if d["stage"]=="cancelled":
                continue
            key=(pid,wid)
            invoiced[key]+=q
            if d["stage"] in ACTIVE:
                committed[key]+=q
            if d["stage"] in PAID:
                paid[key]+=q
            if d["stage"]=="shipped":
                shipped[key]+=q
    ended = workspace["ended_at"] is not None
    for key, st in stocks.items():
        pid,wid=key
        seed=seed_quantity(products[pid],wid)
        if st["on_hand"]!=seed-shipped[key] or st["reserved"]!=(0 if ended else st["draft"]+committed[key]) or st["on_hand"]<st["reserved"] or st["reserved"]<st["draft"] or st["draft"]<0:
            raise unavailable()
    for pid,t in targets.items():
        selected=sum(stocks[(pid,w)]["draft"]+invoiced[(pid,w)] for w in stores)
        if selected>t["target_quantity"] or (t["excluded"] and any(stocks[(pid,w)]["draft"] for w in stores)):
            raise unavailable()
    return dict(order=order,products=products,stores=stores,workspace=workspace,targets=targets,stocks=stocks,docs=docs,units=units,selection_available=available,
                committed=committed,shipped=shipped,paid=paid,invoiced=invoiced)


def document_view(d, sid):
    result=dict(documentId=str(d["id"]),number=d["number"],filename=f"invoice-{d['number']}.pdf",
                url="" if d["stage"]=="cancelled" else f"/api/v3/sessions/{sid}/invoices/{d['id']}",
                warehouseId=d["warehouse_id"],stage=d["stage"],revision=d["revision"],
                issuedAt=utc(d["issued_at"]),paidAt=utc(d["paid_at"]),preparingAt=utc(d["preparing_at"]),
                shippedAt=utc(d["shipped_at"]),cancelledAt=utc(d["cancelled_at"]),plannedDate=d["planned_date"],
                totalKopecks=d["total_kopecks"],sha256=d["sha256"],lines=d["lines"])
    if d["warehouse_id"] is None:
        result["parts"]=[part_view(p) for p in d["parts"]]
    return result


def summarize(s, current_stage):
    items=[]
    money={k:0 for k in ("selected","reserved","invoiced","paid","shipped")}
    quantities=dict.fromkeys(money,0)
    fulfilled=0
    complete=True
    for pid,p in s["products"].items():
        t=s["targets"][pid]
        allocations=[]
        counts=dict.fromkeys(money,0)
        etas=[]
        for wid,w in s["stores"].items():
            key=(pid,wid); st=s["stocks"][key]
            allocations.append(dict(warehouseId=wid,onHand=st["on_hand"],reserved=st["reserved"],available=st["on_hand"]-st["reserved"],draft=st["draft"],committed=0 if s["workspace"]["ended_at"] else s["committed"][key],shipped=s["shipped"][key]))
            counts["selected"]+=st["draft"]+s["invoiced"][key]
            counts["reserved"]+=st["reserved"]
            for k in ("invoiced","paid","shipped"):
                counts[k]+=s[k][key]
            terms = []
            if st["draft"]:
                terms.append(offer_term(s["order"], pid)[0])
            for doc in s["units"]:
                if doc["warehouse_id"] == wid and doc["stage"] != "cancelled":
                    terms.extend(i["shippingEta"] for i in doc["lines"] if i["id"] == pid)
            if terms:
                etas.append(f"{w['name']}: " + ", ".join(dict.fromkeys(terms)))
        for k,q in counts.items():
            money[k]+=q*p["unit_price_kopecks"]
            quantities[k]+=q
        remaining=max(0,t["target_quantity"]-counts["shipped"])
        if not remaining:
            fulfilled+=1
        elif not t["excluded"]:
            complete=False
        is_matched=counts["selected"]>0
        items.append(dict(id=pid,sourceId=pid,clientName=p["client_name"],requestedQuantity=p["requested_quantity"],
            targetQuantity=t["target_quantity"],quantity=counts["selected"] if is_matched else t["target_quantity"],unit=p["unit"],
            supplierName=p["supplier_name"] if is_matched else None,supplierSku=p["supplier_sku"] if is_matched else None,
            unitPriceKopecks=p["unit_price_kopecks"] if is_matched else None,lineTotalKopecks=counts["selected"]*p["unit_price_kopecks"] if is_matched else None,
            status="matched" if is_matched else "excluded" if t["excluded"] else "pending",excluded=t["excluded"],
            **{k+"Quantity":q for k,q in counts.items()},remainingQuantity=remaining,unselectedQuantity=max(0,t["target_quantity"]-counts["selected"]),allocations=allocations,shippingEta="; ".join(etas) or None))
    # Completion requires all selected units shipped; explicit exclusion may only close the remainder.
    complete=complete and quantities["selected"]==quantities["shipped"]
    partial=quantities["shipped"]>0 and not complete
    active=[d for d in s["units"] if d["stage"] in ACTIVE]
    if s["workspace"]["ended_at"]:
        stage=current_stage
        label="Обработка завершена при открытии новой заявки"
    elif current_stage=="received":
        stage="received";label="Заявка получена"
        complete=False
    elif complete:
        stage="shipped";label="Товары отгружены" if quantities["shipped"] else "Обработка завершена: позиции исключены"
        if fulfilled<10 and quantities["shipped"]:
            label=f"Обработка завершена: отгружено {fulfilled} из 10, остаток исключён"
    elif partial:
        stage="preparing";label=f"Частично отгружено: {fulfilled} из 10"
    elif active:
        stage=min((d["stage"] for d in active),key=("invoiced","paid","preparing").index)
        label={"invoiced":"Счёт выставлен","paid":"Оплата получена","preparing":"Готовим к отгрузке"}[stage]
    else:
        stage="matching";label="Подбираем товары"
    matched=sum(i["status"]=="matched" for i in items)
    pending=sum(i["status"]=="pending" for i in items)
    excluded=10-matched-pending
    if any(v>MAX_SAFE for v in money.values()):
        raise unavailable()
    return stage,dict(items=items,matched=matched,pending=pending,excluded=excluded,count=10,totalKopecks=money["selected"] if matched else None,
        **{k+"Kopecks":v for k,v in money.items()},**{k+"Quantity":v for k,v in quantities.items()},
        fulfilledPositions=fulfilled,complete=complete,partial=partial,statusLabel=label,
        invoiceAvailable=any(d["stage"]!="cancelled" for d in s["docs"]))


def movement_view(m):
    return dict(id=str(m["id"]),productId=m["product_id"],warehouseId=m["warehouse_id"],revision=m["revision"],at=utc(m["at"]),
                type=m["type"],quantity=m["quantity"],before=m["before"],after=m["after"],documentId=str(m["batch_id"]) if m["batch_id"] else None)


def validate_movements(s, moves, revision):
    balances = {}
    for pid, wid in s["stocks"]:
        seed = seed_quantity(s["products"][pid], wid)
        balances[(pid,wid)] = dict(onHand=seed,reserved=0,draft=0,available=seed)
    seen = set()
    for m in moves:
        key = (m["product_id"],m["warehouse_id"])
        identity = (*key,m["revision"])
        if key not in balances or identity in seen or not 0 <= m["revision"] <= revision or m["quantity"] <= 0:
            raise unavailable()
        seen.add(identity)
        before = balances[key]
        if m["before"] != before:
            raise unavailable()
        q, kind = m["quantity"],m["type"]
        if kind == "reserve" and m["batch_id"] is None:
            delta = (0,q,q)
        elif kind == "release":
            delta = (0,-q,-q if m["batch_id"] is None else 0)
        elif kind == "commit" and m["batch_id"] is not None:
            delta = (0,0,-q)
        elif kind == "ship" and m["batch_id"] is not None:
            delta = (-q,-q,0)
        elif kind == "reset_release" and m["batch_id"] is None and q == before["reserved"]:
            delta = (0,-q,-before["draft"])
        else:
            raise unavailable()
        after = dict(onHand=before["onHand"]+delta[0],reserved=before["reserved"]+delta[1],draft=before["draft"]+delta[2])
        after["available"] = after["onHand"]-after["reserved"]
        if not 0 <= after["draft"] <= after["reserved"] <= after["onHand"] or m["after"] != after:
            raise unavailable()
        balances[key] = after
    if any(balances[key] != stock_values(st) for key,st in s["stocks"].items()):
        raise unavailable()



def validate_selected_history(s, events, moves):
    # Reconstruct the complete selected-document event/stock contract from frozen
    # header and parts. Each persisted operation must have exactly one event.
    docs={str(d["id"]):d for d in s["docs"] if d["warehouse_id"] is None}
    selected_types={
        "selected_invoice_issued","selected_payment_recorded","selected_invoice_cancelled",
        "selected_preparation_started","selected_shipment_recorded",
    }
    seen=set()
    expected_movements={}
    expected_events={}
    for did,d in docs.items():
        wids=[p["warehouse_id"] for p in d["parts"]]
        expected_events[(did,"selected_invoice_issued",None)]=(d["issued_at"],dict(documentId=did,number=d["number"],totalKopecks=d["total_kopecks"],lines=d["lines"],warehouseIds=wids))
        for kind,at in (("selected_payment_recorded",d["paid_at"]),("selected_invoice_cancelled",d["cancelled_at"])):
            if at is not None:
                expected_events[(did,kind,None)]=(at,dict(documentId=did,warehouseIds=wids,totalKopecks=d["total_kopecks"]))
        for p in d["parts"]:
            wid=p["warehouse_id"]
            for kind,at,from_stage,to_stage in (
                ("selected_preparation_started",p["preparing_at"],"paid","preparing"),
                ("selected_shipment_recorded",p["shipped_at"],"preparing","shipped"),
            ):
                if at is not None:
                    expected_events[(did,kind,wid)]=(at,dict(documentId=did,warehouseId=wid,from_=from_stage,to=to_stage,totalKopecks=p["total_kopecks"]))
                    details=expected_events[(did,kind,wid)][1]
                    details["from"]=details.pop("from_")
    revisions={}
    for e in events:
        if e["type"] not in selected_types:
            if e["type"].startswith("selected_") or (isinstance(e["details"],dict) and str(e["details"].get("documentId")) in docs):
                raise unavailable()
            continue
        details=e["details"]
        if not isinstance(details,dict):
            raise unavailable()
        did=details.get("documentId")
        key=(did,e["type"],details.get("warehouseId"))
        if key in seen or key not in expected_events or (e["at"],details)!=expected_events[key]:
            raise unavailable()
        seen.add(key)
        revisions[key]=e["revision"]
        d=docs[did]
        if e["type"]=="selected_invoice_issued" and e["revision"]!=d["revision"]:
            raise unavailable()
        if e["type"]!="selected_invoice_issued" and e["revision"]<=d["revision"]:
            raise unavailable()
        if e["type"] in ("selected_preparation_started","selected_shipment_recorded"):
            pay_rev=revisions.get((did,"selected_payment_recorded",None))
            if pay_rev is None or e["revision"]<=pay_rev:
                raise unavailable()
        if e["type"]=="selected_shipment_recorded":
            prep_rev=revisions.get((did,"selected_preparation_started",details["warehouseId"]))
            if prep_rev is None or e["revision"]<=prep_rev:
                raise unavailable()
        if e["type"]=="selected_invoice_issued":
            relevant,kind=d["lines"],"commit"
        elif e["type"]=="selected_invoice_cancelled":
            relevant,kind=d["lines"],"release"
        elif e["type"]=="selected_shipment_recorded":
            relevant,kind=next(p["lines"] for p in d["parts"] if p["warehouse_id"]==details["warehouseId"]),"ship"
        else:
            relevant=[]
            kind=None
        for i in relevant:
            mk=(did,e["revision"],i["id"],i["warehouseId"],kind)
            expected_movements[mk]=(i["quantity"],e["at"])
    if seen!=set(expected_events):
        raise unavailable()
    actual={}
    legacy_ids={str(d["id"]) for d in s["docs"] if d["warehouse_id"] is not None}
    for m in moves:
        if m["batch_id"] is None:
            continue
        did=str(m["batch_id"])
        if did in legacy_ids:
            continue
        if did not in docs:
            raise unavailable()
        key=(did,m["revision"],m["product_id"],m["warehouse_id"],m["type"])
        if key in actual:
            raise unavailable()
        actual[key]=(m["quantity"],m["at"])
    if actual!=expected_movements:
        raise unavailable()


def snapshot_v3(conn,row,s=None):
    s=s or state(conn,row)
    stage,view=summarize(s,row["stage"])
    if stage!=row["stage"]:
        raise unavailable()
    events=conn.execute(select(warehouse_events).where(warehouse_events.c.session_id==row["id"]).order_by(warehouse_events.c.revision)).mappings().all()
    if len(events)!=row["revision"]+1 or not events or events[-1]["stage"]!=stage or any(e["revision"]!=i for i,e in enumerate(events)):
        raise unavailable()
    moves=conn.execute(select(movements).where(movements.c.session_id==row["id"]).order_by(movements.c.revision,movements.c.product_id,movements.c.warehouse_id,movements.c.id)).mappings().all()
    validate_movements(s, moves, row["revision"])
    validate_selected_history(s, events, moves)
    return SnapshotV3.model_validate(dict(sessionId=str(row["id"]),orderNumber=NUMBER,payer=s["order"]["payer"],stage=stage,revision=row["revision"],
        expiresAt=utc(row["expires_at"]),endedAt=utc(s["workspace"]["ended_at"]),warehouses=[warehouse_view(w) for w in s["stores"].values()],
        catalogue=[product_view(p) for p in s["products"].values()],invoiceSelectionAvailable=s["selection_available"],documents=[document_view(d,row["id"]) for d in s["docs"]],
        view=view,history=[dict(revision=e["revision"],stage=e["stage"],at=utc(e["at"]),type=e["type"],details=e["details"]) for e in events],
        movements=[movement_view(m) for m in moves]))


def stock_values(st):
    return dict(onHand=st["on_hand"],reserved=st["reserved"],draft=st["draft"],available=st["on_hand"]-st["reserved"])


def change_stock(conn,sid,pid,wid,rev,at,kind,quantity,*,on=0,res=0,draft=0,batch=None):
    predicate=(stock.c.session_id==sid,stock.c.product_id==pid,stock.c.warehouse_id==wid)
    old=conn.execute(select(stock).where(*predicate).with_for_update()).mappings().one()
    values=dict(on_hand=old["on_hand"]+on,reserved=old["reserved"]+res,draft=old["draft"]+draft)
    if not 0<=values["draft"]<=values["reserved"]<=values["on_hand"]:
        raise conflict("INSUFFICIENT_STOCK","Недостаточно свободного остатка.")
    new=conn.execute(update(stock).where(*predicate).values(**values).returning(stock)).mappings().one()
    conn.execute(insert(movements).values(id=uuid4(),session_id=sid,product_id=pid,warehouse_id=wid,revision=rev,at=at,type=kind,quantity=quantity,before=stock_values(old),after=stock_values(new),batch_id=batch))


def set_draft(conn,row,pid,wid,qty,at,rev):
    old=conn.scalar(select(stock.c.draft).where(stock.c.session_id==row["id"],stock.c.product_id==pid,stock.c.warehouse_id==wid))
    diff=qty-old
    if diff:
        change_stock(conn,row["id"],pid,wid,rev,at,"reserve" if diff>0 else "release",abs(diff),res=diff,draft=diff)


def write_lock(conn,sid,credentials,revision):
    row=authorized(conn,sid,credentials,write=True,workflow_version=3)
    if row["revision"]!=revision:
        raise conflict("STALE_REVISION","Состояние изменилось. Обновите страницу.")
    s=state(conn,row)
    if s["workspace"]["ended_at"] is not None:
        raise conflict("WORKSPACE_ENDED","Обработка этой заявки завершена.")
    snapshot_v3(conn,row,s)
    return row,s


def event(conn,row,kind,details,at,*,stage_hint=None):
    stage,_=summarize(state(conn,row),stage_hint or row["stage"])
    rev=row["revision"]+1
    updated=conn.execute(update(sessions).where(sessions.c.id==row["id"]).values(stage=stage,revision=rev).returning(sessions)).mappings().one()
    conn.execute(insert(warehouse_events).values(session_id=row["id"],revision=rev,stage=stage,type=kind,at=at,details=details))
    return snapshot_v3(conn,updated)

def admit(conn):
    # Lock order: admission lock before any session lock for create/reset.
    conn.execute(text("SELECT pg_advisory_xact_lock(853933, 2)"))
    at=now(conn)
    conn.execute(delete(sessions).where(sessions.c.expires_at<=at))
    if conn.scalar(select(func.count()).select_from(sessions))>=CAPACITY:
        raise DomainError(429,"SESSION_CAPACITY","Лимит активных заявок достигнут.")
    return at


def create_record(conn,initial,at):
    order=load_order(conn)
    products,stores=load_catalogue(conn,order)
    stores=creation_stores(stores)
    reader,employee=secrets.token_urlsafe(32),secrets.token_urlsafe(32)
    while reader==employee:
        employee=secrets.token_urlsafe(32)
    row=conn.execute(insert(sessions).values(id=uuid4(),order_number=NUMBER,reader_hash=digest(reader),
        employee_hash=digest(employee),stage=initial,revision=0,expires_at=at+timedelta(hours=24),
        workflow_version=3).returning(sessions)).mappings().one()
    sid=row["id"]
    conn.execute(insert(workspaces).values(session_id=sid))
    conn.execute(insert(warehouse_items),[dict(session_id=sid,product_id=pid,target_quantity=p["requested_quantity"],excluded=False) for pid,p in products.items()])
    conn.execute(insert(stock),[dict(session_id=sid,product_id=pid,warehouse_id=wid,on_hand=seed_quantity(p,wid),reserved=0,draft=0)
        for pid,p in products.items() for wid in stores])
    if initial=="matching":
        for pid,p in products.items():
            if pid!=10:
                set_draft(conn,row,pid,default_store(pid,stores),p["requested_quantity"],at,0)
    conn.execute(insert(warehouse_events).values(session_id=sid,revision=0,type="created",at=at,stage=initial,details={"initialStage":initial}))
    snap=snapshot_v3(conn,row)
    return SessionCreatedV3(sessionId=str(sid),readerToken=reader,employeeToken=employee,expiresAt=utc(row["expires_at"]),snapshot=snap)


@router.get("/health",response_model=Health)
def health_v3():
    with engine().connect() as conn:
        load_catalogue(conn,load_order(conn))
        tables=(workspaces,warehouse_items,stock,batches,warehouse_events,movements)
        if selection_available(conn):
            tables+= (selected_invoices,)
            conn.execute(select(selected_parts.c.invoice_id).limit(1))
        for table in tables:
            conn.execute(select(table.c.session_id).limit(1))
    return {"status":"ok","database":"ok"}


@router.post("/sessions",status_code=201,response_model=SessionCreatedV3)
def create_v3(body:CreateSession):
    with engine().begin() as conn:
        return create_record(conn,body.initialStage,admit(conn))


@router.get("/sessions/{sessionId}",response_model=SnapshotV3)
def get_v3(sessionId:str,credentials:Credentials):
    with engine().begin() as conn:
        return snapshot_v3(conn,authorized(conn,sessionId,credentials,workflow_version=3))


@router.post("/sessions/{sessionId}/start",response_model=SnapshotV3)
def start_v3(sessionId:str,body:Revision,credentials:Credentials):
    with engine().begin() as conn:
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        if row["stage"]!="received":
            raise conflict("INVALID_STAGE","Подбор уже начат.")
        at=now(conn)
        imported=[]
        for pid,t in s["targets"].items():
            if t["excluded"] or pid==10:
                continue
            qty=t["target_quantity"]
            wid=default_store(pid,s["stores"])
            # Default offer only if its entire requested amount fits.
            if qty<=s["stocks"][(pid,wid)]["on_hand"]:
                set_draft(conn,row,pid,wid,qty,at,row["revision"]+1)
                imported.append(pid)
        return event(conn,row,"selection_started",{"productIds":imported},at,stage_hint="matching")


@router.put("/sessions/{sessionId}/items/{productId}/selection",response_model=SnapshotV3)
def select_product(sessionId:str,productId:int,body:Selection,credentials:Credentials):
    with engine().begin() as conn:
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        if productId not in s["products"]:
            raise DomainError(404,"ITEM_NOT_FOUND","Товар не найден.")
        target=s["targets"][productId]
        if any(a.warehouseId not in s["stores"] for a in body.allocations):
            raise conflict("INVALID_WAREHOUSE","Склад не относится к этой заявке.")
        proposed={w:0 for w in s["stores"]}
        proposed.update({a.warehouseId:a.quantity for a in body.allocations})
        # Manual selection starts matching without importing any other offers.
        stage_hint="matching" if row["stage"]=="received" and any(proposed.values()) else None
        issued=sum(s["invoiced"][(productId,w)] for w in s["stores"])
        if body.targetQuantity<issued or sum(proposed.values())+issued>body.targetQuantity:
            raise conflict("QUANTITY_CONFLICT","Количество не может быть меньше выставленного или суммы распределения.")
        for w,q in proposed.items():
            st=s["stocks"][(productId,w)]
            if q>st["on_hand"]-st["reserved"]+st["draft"]:
                raise conflict("INSUFFICIENT_STOCK","Недостаточно свободного остатка.")
        before=dict(targetQuantity=target["target_quantity"],excluded=target["excluded"],
                    allocations=[dict(warehouseId=w,quantity=s["stocks"][(productId,w)]["draft"]) for w in s["stores"]])
        after=dict(targetQuantity=body.targetQuantity,excluded=body.excluded,
                   allocations=[dict(warehouseId=w,quantity=proposed[w]) for w in s["stores"]])
        if before==after:
            return snapshot_v3(conn,row,s)
        at=now(conn)
        conn.execute(update(warehouse_items).where(warehouse_items.c.session_id==row["id"],warehouse_items.c.product_id==productId)
            .values(target_quantity=body.targetQuantity,excluded=body.excluded))
        for w,q in proposed.items():
            set_draft(conn,row,productId,w,q,at,row["revision"]+1)
        return event(conn,row,"selection_changed",{"productId":productId,"before":before,"after":after},at,stage_hint=stage_hint)


@router.post("/sessions/{sessionId}/invoices",response_model=SnapshotV3)
def issue_invoice(sessionId:str,body:Issue,credentials:Credentials):
    with engine().begin() as conn:
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        if row["stage"]=="received":
            raise conflict("SELECTION_NOT_STARTED","Сначала начните подбор.")
        wid=body.warehouseId
        if wid not in s["stores"]:
            raise conflict("INVALID_WAREHOUSE","Склад не относится к этой заявке.")
        if any(d["warehouse_id"]==wid and d["stage"] in ACTIVE for d in s["units"]):
            raise conflict("WAREHOUSE_BATCH_ACTIVE","По складу уже есть неотгруженный счёт.")
        lines=[line(p,s["stores"][wid],s["stocks"][(pid,wid)]["draft"],s["order"]) for pid,p in s["products"].items() if s["stocks"][(pid,wid)]["draft"]]
        if not lines:
            raise conflict("NO_RESERVED_ITEMS","Нет выбранных позиций для этого склада.")
        total=sum(i["lineTotalKopecks"] for i in lines)
        if total>MAX_SAFE:
            raise DomainError(422,"AMOUNT_LIMIT","Сумма превышает допустимый предел.")
        at=now(conn); did=uuid4(); rev=row["revision"]+1
        number="DEMO-853933-"+wid.upper()+"-"+did.hex
        try:
            pdf=generate_invoice(number=number,issued_at=at,payer=s["order"]["payer"],lines=lines,total=total,pending=0,warehouse=warehouse_view(s["stores"][wid]))
        except Exception:
            raise DomainError(503,"INVOICE_GENERATION_FAILED","Не удалось сформировать счёт. Изменения не сохранены.") from None
        conn.execute(insert(batches).values(id=did,session_id=row["id"],warehouse_id=wid,number=number,revision=rev,stage="invoiced",
            issued_at=at,payer=s["order"]["payer"],lines=lines,total_kopecks=total,pdf=pdf,sha256=hashlib.sha256(pdf).hexdigest()))
        for i in lines:
            change_stock(conn,row["id"],i["id"],wid,rev,at,"commit",i["quantity"],draft=-i["quantity"],batch=did)
        return event(conn,row,"invoice_issued",{"documentId":str(did),"warehouseId":wid,"number":number,"totalKopecks":total,"lines":lines},at)



@router.post("/sessions/{sessionId}/invoices/selection",response_model=SnapshotV3)
def issue_selected(sessionId:str,body:IssueSelected,credentials:Credentials):
    with engine().begin() as conn:
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        if not s["selection_available"]:
            raise conflict("FEATURE_UNAVAILABLE","Объединённые счета пока недоступны.")
        if row["stage"]=="received":
            raise conflict("SELECTION_NOT_STARTED","Сначала начните подбор.")
        keys={(i.productId,i.warehouseId) for i in body.items}
        active={u["warehouse_id"] for u in s["units"] if u["stage"] in ACTIVE}
        for pid,wid in keys:
            if wid not in s["stores"]:
                raise conflict("INVALID_WAREHOUSE","Склад не относится к этой заявке.")
            if wid in active:
                raise conflict("WAREHOUSE_BATCH_ACTIVE","По складу уже есть неотгруженный счёт.")
            if not s["stocks"][(pid,wid)]["draft"]:
                raise conflict("NO_RESERVED_ITEMS","Выбранная позиция не зарезервирована.")
        lines=[line(p,s["stores"][wid],s["stocks"][(pid,wid)]["draft"],s["order"])
               for wid in s["stores"] for pid,p in s["products"].items() if (pid,wid) in keys]
        wids=[wid for wid in s["stores"] if any(i["warehouseId"]==wid for i in lines)]
        total=sum(i["lineTotalKopecks"] for i in lines)
        if not 0<total<=MAX_SAFE:
            raise DomainError(422,"AMOUNT_LIMIT","Сумма превышает допустимый предел.")
        at=now(conn);did=uuid4();rev=row["revision"]+1
        number="DEMO-853933-SELECTED-"+did.hex
        try:
            pdf=generate_invoice(number=number,issued_at=at,payer=s["order"]["payer"],lines=lines,total=total,pending=0,
                                 selected_warehouses={wid:s["stores"][wid]["name"] for wid in wids})
        except Exception:
            raise DomainError(503,"INVOICE_GENERATION_FAILED","Не удалось сформировать счёт. Изменения не сохранены.") from None
        conn.execute(insert(selected_invoices).values(id=did,session_id=row["id"],number=number,revision=rev,
            issued_at=at,payer=s["order"]["payer"],lines=lines,total_kopecks=total,pdf=pdf,sha256=hashlib.sha256(pdf).hexdigest()))
        conn.execute(insert(selected_parts),[dict(invoice_id=did,warehouse_id=w,stage="invoiced") for w in wids])
        for i in lines:
            change_stock(conn,row["id"],i["id"],i["warehouseId"],rev,at,"commit",i["quantity"],draft=-i["quantity"],batch=did)
        return event(conn,row,"selected_invoice_issued",dict(documentId=str(did),number=number,totalKopecks=total,lines=lines,warehouseIds=wids),at)


def act_selected(conn,row,s,d,body):
    action=body.action
    did=d["id"]
    if action in ("pay","cancel"):
        if "warehouseId" in body.model_fields_set:
            raise conflict("INVALID_WAREHOUSE","Оплата и отзыв выполняются по всему счёту.")
        if d["stage"]!="invoiced":
            raise conflict("INVALID_BATCH_STAGE","Действие недоступно на текущем этапе счёта.")
        if not body.confirmed:
            raise conflict("CONFIRMATION_REQUIRED","Подтвердите действие.")
        at=now(conn);rev=row["revision"]+1
        for p in d["parts"]:
            wid=p["warehouse_id"]
            if action=="pay":
                change=dict(stage="paid",paid_at=at,planned_date=planned_date(at,max(i["leadBusinessDays"] for i in p["lines"])))
            else:
                change=dict(stage="cancelled",cancelled_at=at)
                for i in p["lines"]:
                    change_stock(conn,row["id"],i["id"],wid,rev,at,"release",i["quantity"],res=-i["quantity"],batch=did)
            conn.execute(update(selected_parts).where(selected_parts.c.invoice_id==did,selected_parts.c.warehouse_id==wid).values(**change))
        conn.execute(update(selected_invoices).where(selected_invoices.c.id==did,selected_invoices.c.session_id==row["id"]).values(**{("paid_at" if action=="pay" else "cancelled_at"):at}))
        return event(conn,row,"selected_payment_recorded" if action=="pay" else "selected_invoice_cancelled",
                     dict(documentId=str(did),warehouseIds=[p["warehouse_id"] for p in d["parts"]],totalKopecks=d["total_kopecks"]),at)
    part=next((p for p in d["parts"] if p["warehouse_id"]==body.warehouseId),None)
    if part is None:
        raise conflict("INVALID_WAREHOUSE","Укажите складскую партию этого счёта.")
    if part["stage"]!=("paid" if action=="prepare" else "preparing"):
        raise conflict("INVALID_BATCH_STAGE","Действие недоступно на текущем этапе партии.")
    if action=="ship" and not body.confirmed:
        raise conflict("CONFIRMATION_REQUIRED","Подтвердите действие.")
    at=now(conn);rev=row["revision"]+1;wid=part["warehouse_id"]
    if action=="prepare":
        change=dict(stage="preparing",preparing_at=at)
    else:
        change=dict(stage="shipped",shipped_at=at)
        for i in part["lines"]:
            q=i["quantity"]
            change_stock(conn,row["id"],i["id"],wid,rev,at,"ship",q,on=-q,res=-q,batch=did)
    conn.execute(update(selected_parts).where(selected_parts.c.invoice_id==did,selected_parts.c.warehouse_id==wid).values(**change))
    return event(conn,row,"selected_preparation_started" if action=="prepare" else "selected_shipment_recorded",
                 {"documentId":str(did),"warehouseId":wid,"from":part["stage"],"to":change["stage"],"totalKopecks":part["total_kopecks"]},at)


def owned_batch(s,documentId):
    try:
        did=UUID(documentId)
    except ValueError:
        raise DomainError(404,"DOCUMENT_NOT_FOUND","Счёт не найден.") from None
    for d in s["docs"]:
        if d["id"]==did:
            return d
    raise DomainError(404,"DOCUMENT_NOT_FOUND","Счёт не найден.")


@router.post("/sessions/{sessionId}/invoices/{documentId}/action",response_model=SnapshotV3)
def act_invoice(sessionId:str,documentId:str,body:BatchAction,credentials:Credentials):
    with engine().begin() as conn:
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        d=owned_batch(s,documentId)
        if d["warehouse_id"] is None:
            return act_selected(conn,row,s,d,body)
        if "warehouseId" in body.model_fields_set:
            raise conflict("INVALID_WAREHOUSE","Для отдельного счёта склад не передаётся.")
        stage=d["stage"]; action=body.action
        allowed={"pay":"invoiced","prepare":"paid","ship":"preparing","cancel":"invoiced"}
        if stage!=allowed[action]:
            raise conflict("INVALID_BATCH_STAGE","Действие недоступно на текущем этапе счёта.")
        if action in ("pay","ship","cancel") and not body.confirmed:
            raise conflict("CONFIRMATION_REQUIRED","Подтвердите действие.")
        at=now(conn); rev=row["revision"]+1; wid=d["warehouse_id"]; did=d["id"]
        changes={}
        if action=="pay":
            changes=dict(stage="paid",paid_at=at,planned_date=planned_date(at,max(i["leadBusinessDays"] for i in d["lines"])))
        elif action=="prepare":
            changes=dict(stage="preparing",preparing_at=at)
        elif action=="ship":
            changes=dict(stage="shipped",shipped_at=at)
            for i in d["lines"]:
                q=i["quantity"]
                change_stock(conn,row["id"],i["id"],wid,rev,at,"ship",q,on=-q,res=-q,batch=did)
        elif action=="cancel":
            changes=dict(stage="cancelled",cancelled_at=at)
            for i in d["lines"]:
                change_stock(conn,row["id"],i["id"],wid,rev,at,"release",i["quantity"],res=-i["quantity"],batch=did)
        conn.execute(update(batches).where(batches.c.id==did,batches.c.session_id==row["id"]).values(**changes))
        return event(conn,row,{"pay":"payment_recorded","prepare":"preparation_started","ship":"shipment_recorded","cancel":"invoice_cancelled"}[action],
            {"documentId":str(did),"warehouseId":wid,"from":stage,"to":changes["stage"],"totalKopecks":d["total_kopecks"]},at)


@router.get("/sessions/{sessionId}/invoices/{documentId}",response_class=Response,responses={200:{"content":{"application/pdf":{},"application/json":{}}}})
def download_invoice(sessionId:str,documentId:str,credentials:Credentials,transport:Literal["pdf","json"]="pdf"):
    with engine().begin() as conn:
        row=authorized(conn,sessionId,credentials,workflow_version=3)
        d=owned_batch(state(conn,row),documentId)
        if d["stage"]=="cancelled":
            raise conflict("INVOICE_CANCELLED","Счёт отозван.")
        table=selected_invoices if d["warehouse_id"] is None else batches
        data=conn.scalar(select(table.c.pdf).where(table.c.session_id==row["id"],table.c.id==d["id"]))
        if not data or hashlib.sha256(data).hexdigest()!=d["sha256"]:
            raise unavailable()
        if transport=="json":
            # A data response cannot be intercepted as an attachment before client validation.
            return JSONResponse({"documentId":str(d["id"]),"filename":f'invoice-{d["number"]}.pdf',
                                 "sha256":d["sha256"],"contentBase64":base64.b64encode(data).decode("ascii")})
        return Response(data,media_type="application/pdf",headers={"Content-Disposition":f'attachment; filename="invoice-{d["number"]}.pdf"'})


@router.post("/sessions/{sessionId}/reset",response_model=SessionCreatedV3,status_code=201)
def reset_v3(sessionId:str,body:Reset,credentials:Credentials):
    if not body.confirmed:
        raise conflict("CONFIRMATION_REQUIRED","Подтвердите начало новой обработки.")
    with engine().begin() as conn:
        at=admit(conn)
        row,s=write_lock(conn,sessionId,credentials,body.expectedRevision)
        # End old workspace without deleting its movements, invoices or historical payments.
        for (pid,wid),st in s["stocks"].items():
            if st["reserved"]:
                change_stock(conn,row["id"],pid,wid,row["revision"]+1,at,"reset_release",st["reserved"],res=-st["reserved"],draft=-st["draft"])
        conn.execute(update(workspaces).where(workspaces.c.session_id==row["id"]).values(ended_at=at))
        replacement=create_record(conn,"received",at)
        event(conn,row,"workspace_reset",{"replacementCreated":True},at)
        return replacement
