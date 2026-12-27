"""Explicit, transactional, repeatable seed. No application startup writes."""
import sys
from sqlalchemy import insert, select, text
from .db import engine, orders, positions
from .domain import original, load_order, checked_bytes, DomainError


def seed():
    data = original()
    checked_bytes("invoice-demo.pdf")
    with engine().begin() as conn:
        conn.execute(text("SELECT pg_advisory_xact_lock(853933, 1)"))
        existing = conn.execute(select(orders.c.number)).scalars().all()
        if not existing:
            conn.execute(insert(orders), {
                "number": data["number"], "payer": data["payer"], "invoice": data["invoice"],
                "currency": data["currency"], "source_payment_status": data["paymentStatus"],
                "processed_count": data["processedCount"], "total_count": data["totalCount"],
                "total_kopecks": data["totalKopecks"], "processing_note": data["processingNote"],
            })
            conn.execute(insert(positions), [
                {"order_number": data["number"], "id": i["id"], "client_name": i["clientName"],
                 "supplier_name": i["supplierName"], "supplier_sku": i["supplierSku"], "quantity": i["quantity"],
                 "unit": i["unit"], "unit_price_kopecks": i["unitPriceKopecks"], "shipping_eta": i["shippingEta"],
                 "status": i["status"]} for i in data["items"]
            ])
        elif existing != [data["number"]]:
            raise DomainError(503, "SEED_MISMATCH", "Unexpected canonical data")
        load_order(conn)
    print("Seed verified: 10 positions; 9 matched; 13178600 kopecks; original PDF SHA256 verified.")


if __name__ == "__main__":
    try:
        seed()
    except Exception as exc:
        print(f"Seed failed ({type(exc).__name__}); no partial seed committed.", file=sys.stderr)
        sys.exit(1)
