"""Canonical training data, checked at the database boundary."""
import csv
import hashlib
import io
import json
from functools import lru_cache
from datetime import timezone
from pathlib import Path

from sqlalchemy import select

from .db import orders, positions

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
HASHES = {
    "order.json": "27a308b4da25dedc0afa65cfea34a045e366370de5eaec74de57817d4b38862a",
    "positions.csv": "678e08e68bf49e31f459246e72a8bb7e50827c7d996dffcf0edbd14e112fee85",
    "invoice-demo.pdf": "2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd",
}
NUMBER = "853933"
STAGES = ("received", "matching", "offer", "invoiced", "paid", "preparing", "shipped")
MAX_SAFE = 2**53 - 1


class DomainError(Exception):
    def __init__(self, status: int, code: str, message: str):
        self.status, self.code, self.message = status, code, message


def unavailable():
    return DomainError(503, "DATABASE_UNAVAILABLE", "Учебные данные временно недоступны.")


def checked_bytes(name):
    try:
        data = (FIXTURES / name).read_bytes()
    except OSError:
        raise unavailable() from None
    if hashlib.sha256(data).hexdigest() != HASHES[name]:
        raise unavailable()
    return data


@lru_cache(maxsize=1)
def original():
    data = json.loads(checked_bytes("order.json"))
    rows = list(csv.DictReader(io.StringIO(checked_bytes("positions.csv").decode("utf-8-sig"))))
    items = data["items"]
    if len(rows) != 10 or len(items) != len(rows):
        raise unavailable()
    for item, row in zip(items, rows, strict=True):
        if set(item) != set(row) or any(("" if v is None else str(v)) != row[k] for k, v in item.items()):
            raise unavailable()
        if item["unitPriceKopecks"] is not None and item["quantity"] * item["unitPriceKopecks"] != item["lineTotalKopecks"]:
            raise unavailable()
    if data["number"] != NUMBER or data["processedCount"] != 9 or data["totalCount"] != 10 or sum(i["lineTotalKopecks"] or 0 for i in items) != 13178600:
        raise unavailable()
    return data


def load_order(conn):
    """Read actual DB rows; compare the fixed demo against the pinned oracle, never substitute it."""
    row = conn.execute(select(orders).where(orders.c.number == NUMBER)).mappings().one_or_none()
    if row is None:
        raise unavailable()
    items = []
    for p in conn.execute(select(positions).where(positions.c.order_number == NUMBER).order_by(positions.c.id)).mappings():
        price = p["unit_price_kopecks"]
        total = None if price is None else p["quantity"] * price
        if total is not None and not 0 <= total <= MAX_SAFE:
            raise unavailable()
        items.append({
            "id": p["id"], "clientName": p["client_name"], "supplierName": p["supplier_name"],
            "supplierSku": p["supplier_sku"], "quantity": p["quantity"], "unit": p["unit"],
            "unitPriceKopecks": price, "lineTotalKopecks": total, "shippingEta": p["shipping_eta"],
            "status": p["status"],
        })
    matched = sum(i["status"] == "matched" for i in items)
    total = sum(i["lineTotalKopecks"] or 0 for i in items)
    if total > MAX_SAFE or (matched, len(items), total) != (row["processed_count"], row["total_count"], row["total_kopecks"]):
        raise unavailable()
    result = {
        "number": row["number"], "payer": row["payer"], "invoice": row["invoice"],
        "currency": row["currency"], "paymentStatus": row["source_payment_status"],
        "processedCount": matched, "totalCount": len(items), "totalKopecks": total,
        "processingNote": row["processing_note"], "items": items,
    }
    if result != original():
        raise unavailable()
    return result


def stage_details(order):
    matched, count = order["processedCount"], order["totalCount"]
    pending = count - matched
    # This backend serves one fixed, independently verified training invoice.
    rest = f"В подборе: {pending} позиция. Она не входит в учебный счёт."
    summary = f"Подобрано {matched} из {count} позиций. {rest}"
    no_action = "От вас пока ничего не требуется."
    return [
        dict(id="received", label="Заявка получена", description="Мы получили вашу заявку. Все позиции ожидают подбора.", next="Подберём товары поставщиков и уточним цены и сроки.", action=no_action),
        dict(id="matching", label="Подбираем товары", description=summary + " Итог может измениться.", next="Подготовим предложение по подобранным позициям.", action=no_action + " Можно скачать предварительный учебный счёт."),
        dict(id="offer", label="Предложение готово", description="Предложение по подобранным товарам готово. " + summary + " Итог может измениться.", next="Подготовим учебный счёт по оценённым позициям.", action="Ознакомьтесь с предложением. В прототипе согласование не отправляется."),
        dict(id="invoiced", label="Счёт выставлен", description="Учебный счёт доступен. " + summary + " Итог может измениться.", next="Сотрудник отметит учебную оплату.", action="Скачайте учебный счёт для ознакомления. Он не предназначен для оплаты."),
        dict(id="paid", label="Оплата получена", description=f"Учебная оплата отмечена только по {matched} позициям счёта. {rest} Реальный платёж не проводился.", next="Начнём подготовку оплаченных в демо позиций к отгрузке.", action=no_action),
        dict(id="preparing", label="Готовим к отгрузке", description=f"В демо комплектуем только {matched} позиций учебного счёта. {rest}", next="Сотрудник подтвердит учебную отгрузку.", action=no_action),
        dict(id="shipped", label="Товары отгружены", description=f"В демо подтверждена отгрузка только {matched} позиций учебного счёта. {rest} Реальной отгрузки не было.", next="Демонстрация обработки позиций счёта завершена.", action=no_action),
    ]


def snapshot(order, stage, session=None, events=()):
    received = stage == "received"
    items = [
        dict(i, supplierName=None, supplierSku=None, unitPriceKopecks=None, lineTotalKopecks=None, shippingEta=None, status="pending") if received else dict(i)
        for i in order["items"]
    ]
    matched = sum(i["status"] == "matched" for i in items)
    paid = stage in ("paid", "preparing", "shipped")
    total = sum(i["lineTotalKopecks"] or 0 for i in items) if matched else None
    return {
        "sessionId": str(session["id"]) if session else None,
        "orderNumber": order["number"], "payer": order["payer"], "invoice": order["invoice"],
        "stage": stage, "revision": session["revision"] if session else 0,
        "stages": stage_details(order),
        "view": {
            "items": items, "matched": matched, "pending": len(items) - matched, "count": len(items),
            "totalKopecks": total, "invoiceAvailable": not received,
            "paymentLabel": "Счёта ещё нет" if received else "Оплачено (демо)" if paid else "Не оплачено",
            "paymentStatus": "not_invoiced" if received else "paid" if paid else "unpaid",
            "paidKopecks": total if paid else None,
            "fulfillmentStatus": stage if stage in ("preparing", "shipped") else "not_started",
        },
        "history": [dict(revision=e["revision"], stage=e["stage"], at=e["at"].astimezone(timezone.utc)) for e in events],
        "expiresAt": session["expires_at"].astimezone(timezone.utc) if session else None,
    }
