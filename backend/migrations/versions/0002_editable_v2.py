"""Add isolated editable v2 orders; preserve legacy records."""
from alembic import op
from sqlalchemy import text

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

def upgrade():
    op.execute('ALTER TABLE demo_sessions ADD COLUMN workflow_version INTEGER NOT NULL DEFAULT 1')
    op.execute('ALTER TABLE demo_sessions ADD COLUMN next_item_id INTEGER NOT NULL DEFAULT 11')
    op.execute('ALTER TABLE demo_sessions ADD COLUMN preliminary_allowed BOOLEAN NOT NULL DEFAULT true')
    op.execute('ALTER TABLE demo_sessions DROP CONSTRAINT session_revision')
    op.execute("ALTER TABLE demo_sessions ADD CONSTRAINT session_revision CHECK ((workflow_version = 1 AND revision BETWEEN 0 AND 6) OR (workflow_version = 2 AND revision >= 0 AND stage <> 'offer'))")
    op.execute('ALTER TABLE demo_sessions ADD CONSTRAINT session_next_item CHECK (next_item_id >= 11)')
    op.execute('CREATE TABLE v2_items (\n\tsession_id UUID NOT NULL, \n\tid INTEGER NOT NULL, \n\tsource_id INTEGER, \n\tsource_unchanged BOOLEAN NOT NULL, \n\tclient_name TEXT NOT NULL, \n\tquantity INTEGER NOT NULL, \n\tunit TEXT NOT NULL, \n\tsupplier_name TEXT, \n\tsupplier_sku TEXT, \n\tunit_price_kopecks BIGINT, \n\tshipping_eta TEXT, \n\tPRIMARY KEY (session_id, id), \n\tCONSTRAINT v2_source_identity UNIQUE (session_id, source_id), \n\tCONSTRAINT v2_item_quantity CHECK (id > 0 AND quantity BETWEEN 1 AND 1000000), \n\tCONSTRAINT v2_item_source CHECK ((source_id IS NOT NULL OR NOT source_unchanged) AND (source_id IS NULL OR source_id = id)), \n\tCONSTRAINT v2_item_client CHECK (char_length(client_name) BETWEEN 1 AND 240 AND char_length(unit) BETWEEN 1 AND 40), \n\tCONSTRAINT v2_item_offer CHECK ((supplier_name IS NULL AND supplier_sku IS NULL AND unit_price_kopecks IS NULL AND shipping_eta IS NULL) OR (supplier_name IS NOT NULL AND supplier_sku IS NOT NULL AND unit_price_kopecks IS NOT NULL AND unit_price_kopecks BETWEEN 0 AND 100000000000 AND char_length(supplier_name) BETWEEN 1 AND 240 AND char_length(supplier_sku) BETWEEN 1 AND 120 AND (shipping_eta IS NULL OR char_length(shipping_eta) BETWEEN 1 AND 240))), \n\tFOREIGN KEY(session_id) REFERENCES demo_sessions (id) ON DELETE CASCADE\n)')
    op.execute("CREATE TABLE v2_events (\n\tsession_id UUID NOT NULL, \n\trevision INTEGER NOT NULL, \n\tstage VARCHAR(16) NOT NULL, \n\ttype VARCHAR(24) NOT NULL, \n\tat TIMESTAMP WITH TIME ZONE NOT NULL, \n\tdetails JSONB NOT NULL, \n\tPRIMARY KEY (session_id, revision), \n\tCONSTRAINT v2_event_revision CHECK (revision >= 0), \n\tCONSTRAINT v2_event_stage CHECK (stage IN ('received','matching','invoiced','paid','preparing','shipped')), \n\tCONSTRAINT v2_event_type CHECK (type IN ('created','stage_changed','item_added','item_updated','item_removed','invoice_issued','invoice_cancelled')), \n\tFOREIGN KEY(session_id) REFERENCES demo_sessions (id) ON DELETE CASCADE\n)")
    op.execute("CREATE TABLE v2_invoices (\n\tid UUID NOT NULL, \n\tsession_id UUID NOT NULL, \n\tnumber VARCHAR(80) NOT NULL, \n\tissued_at TIMESTAMP WITH TIME ZONE NOT NULL, \n\trevision INTEGER NOT NULL, \n\tpayer JSONB NOT NULL, \n\tlines JSONB NOT NULL, \n\ttotal_kopecks BIGINT NOT NULL, \n\tpdf BYTEA NOT NULL, \n\tsha256 VARCHAR(64) NOT NULL, \n\tcancelled_at TIMESTAMP WITH TIME ZONE, \n\tPRIMARY KEY (id), \n\tCONSTRAINT v2_invoice_revision UNIQUE (session_id, revision), \n\tCONSTRAINT v2_invoice_total CHECK (total_kopecks BETWEEN 0 AND 9007199254740991 AND jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) > 0), \n\tCONSTRAINT v2_invoice_cancelled CHECK (cancelled_at IS NULL OR cancelled_at >= issued_at), \n\tFOREIGN KEY(session_id) REFERENCES demo_sessions (id) ON DELETE CASCADE, \n\tUNIQUE (number)\n)")
    op.execute('CREATE UNIQUE INDEX ix_v2_invoices_current ON v2_invoices (session_id) WHERE cancelled_at IS NULL')
    op.execute("CREATE FUNCTION v2_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Event is immutable'; END; $$")
    op.execute('CREATE TRIGGER v2_event_no_update BEFORE UPDATE ON v2_events FOR EACH ROW EXECUTE FUNCTION v2_event_immutable()')
    op.execute("CREATE FUNCTION v2_invoice_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.cancelled_at IS NOT NULL OR NEW.cancelled_at IS NULL OR (to_jsonb(NEW) - 'cancelled_at') IS DISTINCT FROM (to_jsonb(OLD) - 'cancelled_at') THEN RAISE EXCEPTION 'Invoice is immutable'; END IF; RETURN NEW; END; $$")
    op.execute('CREATE TRIGGER v2_invoice_cancel_only BEFORE UPDATE ON v2_invoices FOR EACH ROW EXECUTE FUNCTION v2_invoice_immutable()')


def downgrade():
    conn = op.get_bind()
    conn.execute(text("LOCK TABLE demo_sessions IN ACCESS EXCLUSIVE MODE"))
    if conn.scalar(text("SELECT EXISTS (SELECT 1 FROM demo_sessions WHERE workflow_version = 2)")):
        raise RuntimeError("Refusing downgrade while v2 records exist")
    op.execute('DROP TABLE v2_invoices')
    op.execute('DROP TABLE v2_events')
    op.execute('DROP TABLE v2_items')
    op.execute('DROP FUNCTION v2_invoice_immutable()')
    op.execute('DROP FUNCTION v2_event_immutable()')
    op.execute('ALTER TABLE demo_sessions DROP CONSTRAINT session_revision')
    op.execute('ALTER TABLE demo_sessions DROP CONSTRAINT session_next_item')
    op.execute('ALTER TABLE demo_sessions ADD CONSTRAINT session_revision CHECK (revision BETWEEN 0 AND 6)')
    op.execute('ALTER TABLE demo_sessions DROP COLUMN preliminary_allowed')
    op.execute('ALTER TABLE demo_sessions DROP COLUMN next_item_id')
    op.execute('ALTER TABLE demo_sessions DROP COLUMN workflow_version')
