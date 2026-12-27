"""PostgreSQL-only database boundary; no implicit schema or seed creation."""
import os
from functools import lru_cache

from sqlalchemy import (
    BigInteger, CheckConstraint, Column, DateTime, ForeignKey, Index, Integer,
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
    CheckConstraint(f"stage IN ({STAGE_SQL})", name="session_stage"),
    CheckConstraint("revision BETWEEN 0 AND 6", name="session_revision"),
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
