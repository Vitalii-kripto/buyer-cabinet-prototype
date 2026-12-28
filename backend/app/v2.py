"""Six-stage editable order API; shared auth, capacity, canonical data and transaction boundary."""
import hashlib
import secrets
from datetime import timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Query, Request
from fastapi.responses import Response
from sqlalchemy import delete, func, insert, select, text, update

from .db import engine, sessions, v2_items, v2_events, v2_invoices
from .domain import DomainError, HASHES, MAX_SAFE, NUMBER, load_order, unavailable
from .session_common import CAPACITY, Credentials, authorized, digest, now, pdf_response
from .schemas import CreateSession, Health
from .schemas_v2 import AddItem, AdvanceV2, PatchItem, SnapshotV2, SessionCreatedV2
from .invoice_pdf import generate_invoice, supported

router = APIRouter(prefix="/api/v2")
STAGES = ("received", "matching", "invoiced", "paid", "preparing", "shipped")
MAX_ROWS = 100
EDITABLE = ("received", "matching")
CLIENT = {"clientName": "client_name", "quantity": "quantity", "unit": "unit"}
OFFER = {"supplierName": "supplier_name", "supplierSku": "supplier_sku", "unitPriceKopecks": "unit_price_kopecks", "shippingEta": "shipping_eta"}
OFFER_NULL = dict.fromkeys(OFFER.values())


def conflict(code, message):
    return DomainError(409, code, message)


def invalid(code, message):
    return DomainError(422, code, message)


def ensure_text(values):
    for value in values:
        if isinstance(value, str) and not supported(value):
            raise invalid("UNSUPPORTED_TEXT", "В тексте есть символы, недоступные для печати в счёте.")


def row_to_item(row):
    price = row["unit_price_kopecks"]
    amount = row["quantity"] * price if price is not None else None
    return {
        "id": row["id"], "sourceId": row["source_id"],
        **{key: row[col] for key, col in CLIENT.items()},
        **{key: row[col] for key, col in OFFER.items()},
        "lineTotalKopecks": amount,
        "status": "matched" if price is not None else "pending",
    }


def item_rows(conn, sid):
    return conn.execute(select(v2_items).where(v2_items.c.session_id == sid).order_by(v2_items.c.id)).mappings().all()


def get_items(conn, sid):
    return [row_to_item(row) for row in item_rows(conn, sid)]


def amounts(items):
    matched = [i for i in items if i["status"] == "matched"]
    total = sum(i["lineTotalKopecks"] for i in matched) if matched else None
    if total is not None and (total > MAX_SAFE or any(i["lineTotalKopecks"] > MAX_SAFE for i in matched)):
        raise invalid("AMOUNT_LIMIT", "Сумма превышает допустимый предел.")
    return matched, total


def document_rows(conn, sid):
    # Never materialize the PDF binary when returning a snapshot/history.
    return conn.execute(select(*(c for c in v2_invoices.c if c.name != "pdf")).where(v2_invoices.c.session_id == sid).order_by(v2_invoices.c.revision)).mappings().all()


def doc_meta(d):
    return dict(documentId=str(d["id"]), number=d["number"], filename="invoice-" + d["number"] + ".pdf",
                issuedAt=d["issued_at"].astimezone(timezone.utc), revision=d["revision"],
                totalKopecks=d["total_kopecks"], matched=len(d["lines"]), sha256=d["sha256"],
                cancelledAt=d["cancelled_at"].astimezone(timezone.utc) if d["cancelled_at"] else None)


def current_document(docs):
    active = [d for d in docs if d["cancelled_at"] is None]
    if len(active) > 1:
        raise unavailable()
    return active[0] if active else None


def history_events(conn, row):
    events = conn.execute(select(v2_events).where(v2_events.c.session_id == row["id"]).order_by(v2_events.c.revision)).mappings().all()
    if not events or len(events) != row["revision"] + 1 or events[-1]["stage"] != row["stage"]:
        raise unavailable()
    last = None
    for n, event in enumerate(events):
        stage, kind = event["stage"], event["type"]
        if event["revision"] != n:
            raise unavailable()
        if n == 0:
            valid = kind == "created" and stage in EDITABLE
        elif kind in ("item_added", "item_updated", "item_removed"):
            valid = stage == last and stage in EDITABLE
        elif kind == "invoice_cancelled":
            valid = last == "invoiced" and stage == "matching"
        elif kind == "invoice_issued":
            valid = last == "matching" and stage == "invoiced"
        elif kind == "stage_changed":
            valid = last in STAGES[:-1] and STAGES[STAGES.index(last) + 1] == stage and stage != "invoiced"
        else:
            valid = False
        if not valid:
            raise unavailable()
        last = stage
    return [dict(revision=e["revision"], stage=e["stage"], at=e["at"].astimezone(timezone.utc), type=e["type"], details=e["details"]) for e in events]


def stage_details(count, matched, available):
    pending = count - matched
    summary = f"Подобрано: {matched} из {count}. В подборе: {pending}."
    excluded = f"В счёт и отгрузку не включено позиций: {pending}."
    no_action = "От вас пока ничего не требуется."
    return [
        dict(id="received", label="Заявка получена", description="Заявка получена. Товары ожидают подбора.", next="Начнём подбор товаров.", action=no_action),
        dict(id="matching", label="Подбираем товары", description=summary + (" Доступен предварительный счёт." if available else " Счёт будет доступен после выставления."), next="Выставим счёт по подобранным позициям.", action=no_action),
        dict(id="invoiced", label="Счёт выставлен", description=f"Счёт выставлен на {matched} поз. " + excluded, next="Ожидаем отметку об оплате.", action="Скачайте счёт для ознакомления. Не для оплаты."),
        dict(id="paid", label="Оплата получена", description=f"Оплата отмечена по {matched} поз. счёта. " + excluded, next="Начнём подготовку к отгрузке.", action=no_action),
        dict(id="preparing", label="Готовим к отгрузке", description=f"Готовим к отгрузке {matched} поз. счёта. " + excluded, next="Подтвердим отгрузку.", action=no_action),
        dict(id="shipped", label="Товары отгружены", description=f"Отгрузка подтверждена по {matched} поз. счёта. " + excluded, next="Обработка позиций счёта завершена.", action=no_action),
    ]


def original_composition(items, order):
    return items == [dict(i, sourceId=i["id"]) for i in order["items"]]


def snapshot_v2(conn, row, order=None):
    if row["workflow_version"] != 2 or row["order_number"] != NUMBER:
        raise unavailable()
    order = order or load_order(conn)
    items = get_items(conn, row["id"])
    matched, total = amounts(items)
    count, n = len(items), len(matched)
    stage = row["stage"]
    docs = document_rows(conn, row["id"])
    active = current_document(docs)
    url = f"/api/v2/sessions/{row['id']}/invoice"
    invoice = dict(order["invoice"])
    if stage in EDITABLE:
        if active is not None:
            raise unavailable()
        preliminary = stage == "matching" and row["preliminary_allowed"] and original_composition(items, order)
        if preliminary:
            invoice.update(status="preliminary", documentId=None, issuedAt=None, totalKopecks=total, matched=n, sha256=HASHES["invoice-demo.pdf"])
        else:
            invoice.update(number="", filename="", url="", status="unavailable", documentId=None, issuedAt=None, totalKopecks=None, matched=None, sha256=None)
    else:
        if active is None or active["lines"] != matched or active["total_kopecks"] != total or active["payer"] != order["payer"]:
            raise unavailable()
        meta = doc_meta(active)
        invoice.update(number=meta["number"], filename=meta["filename"], url=url, status="issued",
                       documentId=meta["documentId"], issuedAt=meta["issuedAt"], totalKopecks=meta["totalKopecks"], matched=meta["matched"], sha256=meta["sha256"])
    paid = stage in ("paid", "preparing", "shipped")
    available = invoice["status"] != "unavailable"
    return SnapshotV2.model_validate({
        "sessionId": str(row["id"]), "orderNumber": order["number"], "payer": order["payer"],
        "invoice": invoice, "stage": stage, "revision": row["revision"],
        "stages": stage_details(count, n, invoice["status"] == "preliminary"),
        "view": dict(items=items, matched=n, pending=count-n, count=count, totalKopecks=total,
                     invoiceAvailable=available, paymentLabel="Счёта ещё нет" if stage == "received" else "Оплачено" if paid else "Не оплачено",
                     paymentStatus="not_invoiced" if stage == "received" else "paid" if paid else "unpaid",
                     paidKopecks=active["total_kopecks"] if paid else None,
                     fulfillmentStatus=stage if stage in ("preparing", "shipped") else "not_started"),
        "history": history_events(conn, row), "expiresAt": row["expires_at"].astimezone(timezone.utc),
        "documents": [doc_meta(d) for d in docs],
    })


def lock_write(conn, sid, credentials, revision):
    row = authorized(conn, sid, credentials, write=True, workflow_version=2)
    if row["revision"] != revision:
        raise conflict("STALE_REVISION", "Состояние изменилось. Обновите страницу.")
    # Fail closed on inconsistent persisted state before mutation.
    snapshot_v2(conn, row)
    return row


def ensure_editable(row):
    if row["stage"] not in EDITABLE:
        raise conflict("ITEMS_LOCKED", "Редактирование недоступно после выставления счёта.")


def event(conn, row, kind, details, *, stage=None, at=None, **changes):
    revision = row["revision"] + 1
    stage = stage or row["stage"]
    updated = conn.execute(update(sessions).where(sessions.c.id == row["id"]).values(stage=stage, revision=revision, **changes).returning(sessions)).mappings().one()
    conn.execute(insert(v2_events).values(session_id=row["id"], revision=revision, stage=stage, type=kind, at=at or now(conn), details=details))
    # Validate the public result while the transaction remains rollback-able.
    return snapshot_v2(conn, updated)


def owned_item(conn, sid, iid):
    item = conn.execute(select(v2_items).where(v2_items.c.session_id == sid, v2_items.c.id == iid)).mappings().one_or_none()
    if item is None:
        raise DomainError(404, "ITEM_NOT_FOUND", "Позиция не найдена.")
    return item


@router.get("/health", response_model=Health)
def health_v2():
    with engine().connect() as conn:
        load_order(conn)
        conn.execute(select(sessions.c.workflow_version).limit(1))
        for table in (v2_items, v2_events, v2_invoices):
            conn.execute(select(table.c.session_id).limit(1))
    return {"status": "ok", "database": "ok"}


@router.post("/sessions", status_code=201, response_model=SessionCreatedV2)
def create_v2(body: CreateSession):
    with engine().begin() as conn:
        order = load_order(conn)
        conn.execute(text("SELECT pg_advisory_xact_lock(853933, 2)"))
        created = now(conn)
        # Legacy and v2 share the active-session budget. Only expired rows are cleaned.
        conn.execute(delete(sessions).where(sessions.c.expires_at <= created))
        if conn.scalar(select(func.count()).select_from(sessions)) >= CAPACITY:
            raise DomainError(429, "SESSION_CAPACITY", "Лимит активных заявок достигнут.")
        reader, employee = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        while reader == employee:
            employee = secrets.token_urlsafe(32)
        row = conn.execute(insert(sessions).values(
            id=uuid4(), order_number=order["number"], reader_hash=digest(reader), employee_hash=digest(employee),
            stage=body.initialStage, revision=0, expires_at=created + timedelta(hours=24), workflow_version=2,
            next_item_id=max(i["id"] for i in order["items"])+1, preliminary_allowed=True,
        ).returning(sessions)).mappings().one()
        data = []
        for i in order["items"]:
            item = dict(session_id=row["id"], id=i["id"], source_id=i["id"], source_unchanged=True,
                        **{col: i[key] for key, col in CLIENT.items()})
            item.update(OFFER_NULL if body.initialStage == "received" else {col: i[key] for key, col in OFFER.items()})
            data.append(item)
        conn.execute(insert(v2_items), data)
        conn.execute(insert(v2_events).values(session_id=row["id"], revision=0, stage=row["stage"], type="created", at=created, details={"initialStage": row["stage"], "count": len(data)}))
        snap = snapshot_v2(conn, row, order)
        return SessionCreatedV2(sessionId=str(row["id"]), readerToken=reader, employeeToken=employee,
                                expiresAt=row["expires_at"].astimezone(timezone.utc), snapshot=snap)


@router.get("/sessions/{sessionId}", response_model=SnapshotV2)
def get_v2(sessionId: str, credentials: Credentials):
    with engine().begin() as conn:
        return snapshot_v2(conn, authorized(conn, sessionId, credentials, workflow_version=2))


@router.post("/sessions/{sessionId}/items", response_model=SnapshotV2)
def add_item(sessionId: str, body: AddItem, credentials: Credentials):
    with engine().begin() as conn:
        row = lock_write(conn, sessionId, credentials, body.expectedRevision)
        ensure_editable(row)
        if len(item_rows(conn, row["id"])) >= MAX_ROWS:
            raise conflict("ITEM_LIMIT", "Достигнут лимит позиций.")
        fields = {col: getattr(body, key) for key, col in CLIENT.items()}
        ensure_text(fields.values())
        item = conn.execute(insert(v2_items).values(session_id=row["id"], id=row["next_item_id"], source_id=None, source_unchanged=False, **fields, **OFFER_NULL).returning(v2_items)).mappings().one()
        return event(conn, row, "item_added", {"itemId": item["id"], "after": row_to_item(item)}, next_item_id=row["next_item_id"]+1, preliminary_allowed=False)


@router.patch("/sessions/{sessionId}/items/{itemId}", response_model=SnapshotV2)
def patch_item(sessionId: str, itemId: int, body: PatchItem, credentials: Credentials):
    with engine().begin() as conn:
        row = lock_write(conn, sessionId, credentials, body.expectedRevision)
        ensure_editable(row)
        old = owned_item(conn, row["id"], itemId)
        fields = {col: getattr(body, key) for key, col in CLIENT.items() if key in body.model_fields_set}
        client_changed = any(old[k] != v for k, v in fields.items())
        if "offer" in body.model_fields_set:
            if row["stage"] != "matching":
                raise conflict("OFFER_NOT_ALLOWED", "Предложение можно редактировать только при подборе.")
            fields.update(OFFER_NULL if body.offer is None else {col: getattr(body.offer, key) for key, col in OFFER.items()})
        ensure_text(fields.values())
        if not any(old[k] != v for k, v in fields.items()):
            return snapshot_v2(conn, row)
        if client_changed:
            fields["source_unchanged"] = False
        new = conn.execute(update(v2_items).where(v2_items.c.session_id == row["id"], v2_items.c.id == itemId).values(**fields).returning(v2_items)).mappings().one()
        return event(conn, row, "item_updated", {"itemId": itemId, "before": row_to_item(old), "after": row_to_item(new)}, preliminary_allowed=False)


@router.delete("/sessions/{sessionId}/items/{itemId}", response_model=SnapshotV2)
def remove_item(sessionId: str, itemId: int, credentials: Credentials, request: Request, expectedRevision: int = Query(ge=0)):
    if set(request.query_params) != {"expectedRevision"} or len(request.query_params.getlist("expectedRevision")) != 1:
        raise invalid("INVALID_REQUEST", "Укажите только expectedRevision.")
    with engine().begin() as conn:
        row = lock_write(conn, sessionId, credentials, expectedRevision)
        ensure_editable(row)
        old = owned_item(conn, row["id"], itemId)
        conn.execute(delete(v2_items).where(v2_items.c.session_id == row["id"], v2_items.c.id == itemId))
        return event(conn, row, "item_removed", {"itemId": itemId, "before": row_to_item(old)}, preliminary_allowed=False)


@router.post("/sessions/{sessionId}/advance", response_model=SnapshotV2)
def advance_v2(sessionId: str, body: AdvanceV2, credentials: Credentials):
    with engine().begin() as conn:
        row = lock_write(conn, sessionId, credentials, body.expectedRevision)
        stage = row["stage"]
        if stage == "shipped":
            raise conflict("TERMINAL_STAGE", "Обработка завершена.")
        next_stage = STAGES[STAGES.index(stage)+1]
        if next_stage in ("paid", "shipped") and not body.confirmed:
            raise conflict("CONFIRMATION_REQUIRED", "Подтвердите действие.")
        order = load_order(conn)
        if stage == "received":
            source = {i["id"]: i for i in order["items"]}
            imported = []
            for item in item_rows(conn, row["id"]):
                original = source.get(item["source_id"])
                if original and item["source_unchanged"] and all(item[col] == original[key] for key, col in CLIENT.items()):
                    fields = {col: original[key] for key, col in OFFER.items()}
                    conn.execute(update(v2_items).where(v2_items.c.session_id == row["id"], v2_items.c.id == item["id"]).values(**fields))
                    if original["status"] == "matched":
                        imported.append(item["id"])
            return event(conn, row, "stage_changed", {"from": stage, "to": next_stage, "importedOfferItemIds": imported}, stage=next_stage)
        if stage == "matching":
            items = get_items(conn, row["id"])
            lines, total = amounts(items)
            if not lines:
                raise conflict("NO_MATCHED_ITEMS", "Для выставления счёта подберите хотя бы одну позицию.")
            issued = now(conn)
            did = uuid4()
            number = "DEMO-853933-" + did.hex
            try:
                pdf = generate_invoice(number=number, issued_at=issued, payer=order["payer"], lines=lines, total=total, pending=len(items)-len(lines))
            except Exception:
                raise DomainError(503, "INVOICE_GENERATION_FAILED", "Не удалось сформировать счёт. Изменения не сохранены.") from None
            sha = hashlib.sha256(pdf).hexdigest()
            doc = conn.execute(insert(v2_invoices).values(
                id=did, session_id=row["id"], number=number, issued_at=issued, revision=row["revision"]+1,
                payer=order["payer"], lines=lines, total_kopecks=total, pdf=pdf, sha256=sha,
            ).returning(*(c for c in v2_invoices.c if c.name != "pdf"))).mappings().one()
            return event(conn, row, "invoice_issued", {"from": stage, "to": next_stage, "documentId": str(did), "number": number, "totalKopecks": total, "matched": len(lines)}, stage=next_stage, at=issued, preliminary_allowed=False)
        active = current_document(document_rows(conn, row["id"]))
        if active is None:
            raise unavailable()
        return event(conn, row, "stage_changed", {"from": stage, "to": next_stage, "documentId": str(active["id"]), "totalKopecks": active["total_kopecks"], "matched": len(active["lines"])}, stage=next_stage)


@router.post("/sessions/{sessionId}/invoice/cancel", response_model=SnapshotV2)
def cancel_invoice(sessionId: str, body: AdvanceV2, credentials: Credentials):
    with engine().begin() as conn:
        row = lock_write(conn, sessionId, credentials, body.expectedRevision)
        if row["stage"] != "invoiced":
            raise conflict("INVOICE_NOT_CANCELLABLE", "Отозвать можно только неоплаченный счёт.")
        if not body.confirmed:
            raise conflict("CONFIRMATION_REQUIRED", "Подтвердите отзыв счёта.")
        active = current_document(document_rows(conn, row["id"]))
        if active is None:
            raise unavailable()
        cancelled = now(conn)
        conn.execute(update(v2_invoices).where(v2_invoices.c.id == active["id"], v2_invoices.c.session_id == row["id"]).values(cancelled_at=cancelled))
        return event(conn, row, "invoice_cancelled", {"from": "invoiced", "to": "matching", "documentId": str(active["id"]), "number": active["number"]}, stage="matching", at=cancelled, preliminary_allowed=False)


@router.get("/sessions/{sessionId}/invoice", response_class=Response, responses={200: {"content": {"application/pdf": {}}}})
def invoice_v2(sessionId: str, credentials: Credentials):
    with engine().begin() as conn:
        row = authorized(conn, sessionId, credentials, workflow_version=2)
        snap = snapshot_v2(conn, row)
        if snap.invoice.status == "preliminary":
            return pdf_response("matching")
        if snap.invoice.status != "issued":
            raise conflict("INVOICE_UNAVAILABLE", "Счёт пока недоступен.")
        d = conn.execute(select(v2_invoices.c.pdf, v2_invoices.c.sha256).where(v2_invoices.c.session_id == row["id"], v2_invoices.c.cancelled_at.is_(None))).mappings().one_or_none()
        if d is None or hashlib.sha256(d["pdf"]).hexdigest() != d["sha256"] or d["sha256"] != snap.invoice.sha256:
            raise unavailable()
        return Response(d["pdf"], media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{snap.invoice.filename}"'})
