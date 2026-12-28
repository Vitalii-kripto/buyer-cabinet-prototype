"""PostgreSQL-only database boundary; no implicit schema or seed creation."""
import os
from functools import lru_cache

from sqlalchemy import (
    BigInteger, CheckConstraint, Column, DateTime, ForeignKey, Index, Integer, Boolean,
    MetaData, String, Table, Text, Uuid, create_engine, event,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.engine import make_url

STAGE_SQL = "'received','matching','offer','invoiced','paid','preparing','shipped'"
metadata = MetaData()
orders = Table(
    "orders", metadata,
    Column("number", String(32), primary_key=True),
    Column("payer", JSONB, nullable=False),
    Column("invoice", JSONB, nullable=False),
    Column("currency", String(3), nullable=False),
    Column("source_payment_status", String(16), nullable=False),
    Column("processed_count", Integer, nullable=False),
    Column("total_count", Integer, nullable=False),
    Column("total_kopecks", BigInteger, nullable=False),
    Column("processing_note", Text, nullable=False),
    CheckConstraint("currency = 'RUB' AND source_payment_status = 'unpaid'", name="order_training"),
    CheckConstraint("total_count > 0 AND processed_count BETWEEN 0 AND total_count AND total_kopecks >= 0", name="order_counts"),
)
positions = Table(
    "positions", metadata,
    Column("order_number", String(32), ForeignKey("orders.number"), primary_key=True),
    Column("id", Integer, primary_key=True),
    Column("client_name", Text, nullable=False),
    Column("supplier_name", Text),
    Column("supplier_sku", Text),
    Column("quantity", Integer, nullable=False),
    Column("unit", Text, nullable=False),
    Column("unit_price_kopecks", BigInteger),
    Column("shipping_eta", Text),
    Column("status", String(16), nullable=False),
    CheckConstraint("id > 0 AND quantity > 0", name="position_quantity"),
    CheckConstraint(
        "(status = 'pending' AND supplier_name IS NULL AND supplier_sku IS NULL "
        "AND unit_price_kopecks IS NULL AND shipping_eta IS NULL) OR "
        "(status = 'matched' AND supplier_name IS NOT NULL AND supplier_sku IS NOT NULL "
        "AND unit_price_kopecks IS NOT NULL AND unit_price_kopecks >= 0)",
        name="position_offer",
    ),
)
sessions = Table(
    "demo_sessions", metadata,
    Column("id", Uuid, primary_key=True),
    Column("order_number", String(32), ForeignKey("orders.number"), nullable=False),
    Column("reader_hash", String(64), nullable=False, unique=True),
    Column("employee_hash", String(64), nullable=False, unique=True),
    Column("stage", String(16), nullable=False),
    Column("revision", Integer, nullable=False),
    Column("expires_at", DateTime(timezone=True), nullable=False),
    Column("workflow_version", Integer, nullable=False, server_default="1"),
    Column("next_item_id", Integer, nullable=False, server_default="11"),
    Column("preliminary_allowed", Boolean, nullable=False, server_default="true"),
    CheckConstraint(f"stage IN ({STAGE_SQL})", name="session_stage"),
    CheckConstraint("(workflow_version = 1 AND revision BETWEEN 0 AND 6) OR (workflow_version = 2 AND revision >= 0 AND stage <> 'offer')", name="session_revision"),
    CheckConstraint("next_item_id >= 11", name="session_next_item"),
    CheckConstraint("reader_hash <> employee_hash", name="session_distinct_capabilities"),
)
Index("ix_demo_sessions_expires_at", sessions.c.expires_at)
history = Table(
    "history", metadata,
    Column("session_id", Uuid, ForeignKey("demo_sessions.id", ondelete="CASCADE"), primary_key=True),
    Column("revision", Integer, primary_key=True),
    Column("stage", String(16), nullable=False),
    Column("at", DateTime(timezone=True), nullable=False),
    CheckConstraint(f"stage IN ({STAGE_SQL})", name="history_stage"),
    CheckConstraint("revision BETWEEN 0 AND 6", name="history_revision"),
)


class ConfigurationError(RuntimeError):
    pass


@lru_cache(maxsize=1)
def engine():
    raw = os.environ.get("DATABASE_URL")
    if not raw:
        raise ConfigurationError("DATABASE_URL is required")
    try:
        url = make_url(raw)
    except Exception:
        raise ConfigurationError("Invalid database configuration") from None
    if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"}:
        raise ConfigurationError("PostgreSQL with psycopg is required")
    url = url.set(drivername="postgresql+psycopg")
    db = create_engine(
        url, pool_pre_ping=True, pool_size=2, max_overflow=3,
        pool_timeout=5, hide_parameters=True,
        connect_args={"connect_timeout": 5},
    )

    @event.listens_for(db, "begin")
    def transaction_limits(connection):
        # SET LOCAL is scoped to the transaction, including pooled connections.
        connection.exec_driver_sql("SET LOCAL statement_timeout = '10s'")
        connection.exec_driver_sql("SET LOCAL lock_timeout = '5s'")

    return db

# Extend current metadata and freeze migration DDL (legacy revision untouched).
from sqlalchemy import Boolean, LargeBinary, ForeignKeyConstraint, UniqueConstraint, text

v2_items = Table(
    "v2_items", metadata,
    Column("session_id", Uuid, ForeignKey("demo_sessions.id", ondelete="CASCADE"), primary_key=True),
    Column("id", Integer, primary_key=True),
    Column("source_id", Integer),
    Column("source_unchanged", Boolean, nullable=False),
    Column("client_name", Text, nullable=False),
    Column("quantity", Integer, nullable=False),
    Column("unit", Text, nullable=False),
    Column("supplier_name", Text),
    Column("supplier_sku", Text),
    Column("unit_price_kopecks", BigInteger),
    Column("shipping_eta", Text),
    UniqueConstraint("session_id", "source_id", name="v2_source_identity"),
    CheckConstraint("id > 0 AND quantity BETWEEN 1 AND 1000000", name="v2_item_quantity"),
    CheckConstraint("(source_id IS NOT NULL OR NOT source_unchanged) AND (source_id IS NULL OR source_id = id)", name="v2_item_source"),
    CheckConstraint("char_length(client_name) BETWEEN 1 AND 240 AND char_length(unit) BETWEEN 1 AND 40", name="v2_item_client"),
    CheckConstraint("(supplier_name IS NULL AND supplier_sku IS NULL AND unit_price_kopecks IS NULL AND shipping_eta IS NULL) OR (supplier_name IS NOT NULL AND supplier_sku IS NOT NULL AND unit_price_kopecks IS NOT NULL AND unit_price_kopecks BETWEEN 0 AND 100000000000 AND char_length(supplier_name) BETWEEN 1 AND 240 AND char_length(supplier_sku) BETWEEN 1 AND 120 AND (shipping_eta IS NULL OR char_length(shipping_eta) BETWEEN 1 AND 240))", name="v2_item_offer"),
)
v2_events = Table(
    "v2_events", metadata,
    Column("session_id", Uuid, ForeignKey("demo_sessions.id", ondelete="CASCADE"), primary_key=True),
    Column("revision", Integer, primary_key=True),
    Column("stage", String(16), nullable=False),
    Column("type", String(24), nullable=False),
    Column("at", DateTime(timezone=True), nullable=False),
    Column("details", JSONB, nullable=False),
    CheckConstraint("revision >= 0", name="v2_event_revision"),
    CheckConstraint("stage IN ('received','matching','invoiced','paid','preparing','shipped')", name="v2_event_stage"),
    CheckConstraint("type IN ('created','stage_changed','item_added','item_updated','item_removed','invoice_issued','invoice_cancelled')", name="v2_event_type"),
)
v2_invoices = Table(
    "v2_invoices", metadata,
    Column("id", Uuid, primary_key=True),
    Column("session_id", Uuid, ForeignKey("demo_sessions.id", ondelete="CASCADE"), nullable=False),
    Column("number", String(80), nullable=False, unique=True),
    Column("issued_at", DateTime(timezone=True), nullable=False),
    Column("revision", Integer, nullable=False),
    Column("payer", JSONB, nullable=False),
    Column("lines", JSONB, nullable=False),
    Column("total_kopecks", BigInteger, nullable=False),
    Column("pdf", LargeBinary, nullable=False),
    Column("sha256", String(64), nullable=False),
    Column("cancelled_at", DateTime(timezone=True)),
    UniqueConstraint("session_id", "revision", name="v2_invoice_revision"),
    CheckConstraint("total_kopecks BETWEEN 0 AND 9007199254740991 AND jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0", name="v2_invoice_total"),
    CheckConstraint("cancelled_at IS NULL OR cancelled_at >= issued_at", name="v2_invoice_cancelled"),
)
Index("ix_v2_invoices_current", v2_invoices.c.session_id, unique=True, postgresql_where=v2_invoices.c.cancelled_at.is_(None))
