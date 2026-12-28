"""Add three source-term warehouse definitions without changing any workspace."""
from alembic import op
from sqlalchemy import text

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("ALTER TABLE v3_warehouses DROP CONSTRAINT v3_warehouse_identity")
    op.execute("ALTER TABLE v3_warehouses ADD CONSTRAINT v3_warehouse_identity CHECK ((id='main' AND lead_business_days=1) OR (id='remote' AND lead_business_days=5) OR (id='fast' AND lead_business_days=3) OR (id='regional' AND lead_business_days=7) OR (id='long' AND lead_business_days=10))")
    op.execute("INSERT INTO v3_warehouses(id,name,lead_business_days) VALUES ('fast','Основной склад',3),('regional','Региональный склад',7),('long','Удалённый склад',10)")


def downgrade():
    conn = op.get_bind()
    # Prevent concurrent new workspaces from racing the dependency check.
    conn.execute(text("LOCK TABLE v3_warehouses, v3_stock, v3_batches, v3_movements IN ACCESS EXCLUSIVE MODE"))
    for table in ("v3_stock", "v3_batches", "v3_movements"):
        if conn.scalar(text(f"SELECT EXISTS (SELECT 1 FROM {table} WHERE warehouse_id IN ('fast','regional','long'))")):
            raise RuntimeError("Refusing downgrade while three-warehouse records exist")
    # Only remove the new definitions; the old immutable rows stay untouched.
    op.execute("ALTER TABLE v3_warehouses DISABLE TRIGGER v3_warehouses_immutable")
    op.execute("DELETE FROM v3_warehouses WHERE id IN ('fast','regional','long')")
    op.execute("ALTER TABLE v3_warehouses ENABLE TRIGGER v3_warehouses_immutable")
    op.execute("ALTER TABLE v3_warehouses DROP CONSTRAINT v3_warehouse_identity")
    op.execute("ALTER TABLE v3_warehouses ADD CONSTRAINT v3_warehouse_identity CHECK ((id='main' AND lead_business_days=1) OR (id='remote' AND lead_business_days=5) )")
