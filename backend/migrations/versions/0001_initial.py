"""Initial PostgreSQL schema, frozen revision."""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

def upgrade():
    op.execute("CREATE TABLE orders (\n\tnumber VARCHAR(32) NOT NULL, \n\tpayer JSONB NOT NULL, \n\tinvoice JSONB NOT NULL, \n\tcurrency VARCHAR(3) NOT NULL, \n\tsource_payment_status VARCHAR(16) NOT NULL, \n\tprocessed_count INTEGER NOT NULL, \n\ttotal_count INTEGER NOT NULL, \n\ttotal_kopecks BIGINT NOT NULL, \n\tprocessing_note TEXT NOT NULL, \n\tPRIMARY KEY (number), \n\tCONSTRAINT order_training CHECK (currency = 'RUB' AND source_payment_status = 'unpaid'), \n\tCONSTRAINT order_counts CHECK (total_count > 0 AND processed_count BETWEEN 0 AND total_count AND total_kopecks >= 0)\n)")
    op.execute("CREATE TABLE demo_sessions (\n\tid UUID NOT NULL, \n\torder_number VARCHAR(32) NOT NULL, \n\treader_hash VARCHAR(64) NOT NULL, \n\temployee_hash VARCHAR(64) NOT NULL, \n\tstage VARCHAR(16) NOT NULL, \n\trevision INTEGER NOT NULL, \n\texpires_at TIMESTAMP WITH TIME ZONE NOT NULL, \n\tPRIMARY KEY (id), \n\tCONSTRAINT session_stage CHECK (stage IN ('received','matching','offer','invoiced','paid','preparing','shipped')), \n\tCONSTRAINT session_revision CHECK (revision BETWEEN 0 AND 6), \n\tCONSTRAINT session_distinct_capabilities CHECK (reader_hash <> employee_hash), \n\tFOREIGN KEY(order_number) REFERENCES orders (number), \n\tUNIQUE (reader_hash), \n\tUNIQUE (employee_hash)\n)")
    op.execute('CREATE INDEX ix_demo_sessions_expires_at ON demo_sessions (expires_at)')
    op.execute("CREATE TABLE positions (\n\torder_number VARCHAR(32) NOT NULL, \n\tid INTEGER NOT NULL, \n\tclient_name TEXT NOT NULL, \n\tsupplier_name TEXT, \n\tsupplier_sku TEXT, \n\tquantity INTEGER NOT NULL, \n\tunit TEXT NOT NULL, \n\tunit_price_kopecks BIGINT, \n\tshipping_eta TEXT, \n\tstatus VARCHAR(16) NOT NULL, \n\tPRIMARY KEY (order_number, id), \n\tCONSTRAINT position_quantity CHECK (id > 0 AND quantity > 0), \n\tCONSTRAINT position_offer CHECK ((status = 'pending' AND supplier_name IS NULL AND supplier_sku IS NULL AND unit_price_kopecks IS NULL AND shipping_eta IS NULL) OR (status = 'matched' AND supplier_name IS NOT NULL AND supplier_sku IS NOT NULL AND unit_price_kopecks IS NOT NULL AND unit_price_kopecks >= 0)), \n\tFOREIGN KEY(order_number) REFERENCES orders (number)\n)")
    op.execute("CREATE TABLE history (\n\tsession_id UUID NOT NULL, \n\trevision INTEGER NOT NULL, \n\tstage VARCHAR(16) NOT NULL, \n\tat TIMESTAMP WITH TIME ZONE NOT NULL, \n\tPRIMARY KEY (session_id, revision), \n\tCONSTRAINT history_stage CHECK (stage IN ('received','matching','offer','invoiced','paid','preparing','shipped')), \n\tCONSTRAINT history_revision CHECK (revision BETWEEN 0 AND 6), \n\tFOREIGN KEY(session_id) REFERENCES demo_sessions (id) ON DELETE CASCADE\n)")
    op.execute("CREATE FUNCTION reject_template_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Canonical template is immutable'; END; $$")
    op.execute('CREATE TRIGGER immutable_orders BEFORE UPDATE OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION reject_template_mutation()')
    op.execute('CREATE TRIGGER immutable_positions BEFORE UPDATE OR DELETE ON positions FOR EACH ROW EXECUTE FUNCTION reject_template_mutation()')


def downgrade():
    op.drop_table("history")
    op.drop_table("positions")
    op.drop_table("demo_sessions")
    op.drop_table("orders")
    op.execute("DROP FUNCTION reject_template_mutation()")
