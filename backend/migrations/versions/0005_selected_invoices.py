"""Add selected invoice headers and fulfillment parts without modifying legacy rows."""
from alembic import op
from sqlalchemy import text

revision="0005"
down_revision="0004"
branch_labels=None
depends_on=None

def upgrade():
    op.execute("CREATE TABLE v3_selected_invoices (\n\tid UUID NOT NULL, \n\tsession_id UUID NOT NULL, \n\tnumber VARCHAR(80) NOT NULL, \n\trevision INTEGER NOT NULL, \n\tissued_at TIMESTAMP WITH TIME ZONE NOT NULL, \n\tpaid_at TIMESTAMP WITH TIME ZONE, \n\tcancelled_at TIMESTAMP WITH TIME ZONE, \n\tpayer JSONB NOT NULL, \n\tlines JSONB NOT NULL, \n\ttotal_kopecks BIGINT NOT NULL, \n\tpdf BYTEA NOT NULL, \n\tsha256 VARCHAR(64) NOT NULL, \n\tPRIMARY KEY (id), \n\tCONSTRAINT v3_selected_revision UNIQUE (session_id, revision), \n\tCONSTRAINT v3_selected_amount CHECK (revision>0 AND total_kopecks BETWEEN 1 AND 9007199254740991 AND jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 30), \n\tCONSTRAINT v3_selected_lifecycle CHECK ((paid_at IS NULL OR paid_at>=issued_at) AND (cancelled_at IS NULL OR cancelled_at>=issued_at) AND (paid_at IS NULL OR cancelled_at IS NULL)), \n\tFOREIGN KEY(session_id) REFERENCES v3_workspaces (session_id) ON DELETE CASCADE, \n\tUNIQUE (number)\n)")
    op.execute("CREATE TABLE v3_selected_parts (\n\tinvoice_id UUID NOT NULL, \n\twarehouse_id VARCHAR(16) NOT NULL, \n\tstage VARCHAR(16) NOT NULL, \n\tpaid_at TIMESTAMP WITH TIME ZONE, \n\tpreparing_at TIMESTAMP WITH TIME ZONE, \n\tshipped_at TIMESTAMP WITH TIME ZONE, \n\tcancelled_at TIMESTAMP WITH TIME ZONE, \n\tplanned_date DATE, \n\tPRIMARY KEY (invoice_id, warehouse_id), \n\tCONSTRAINT v3_selected_part_lifecycle CHECK ((stage='invoiced' AND paid_at IS NULL AND preparing_at IS NULL AND shipped_at IS NULL AND cancelled_at IS NULL AND planned_date IS NULL) OR (stage='paid' AND paid_at IS NOT NULL AND planned_date IS NOT NULL AND preparing_at IS NULL AND shipped_at IS NULL AND cancelled_at IS NULL) OR (stage='preparing' AND paid_at IS NOT NULL AND planned_date IS NOT NULL AND preparing_at IS NOT NULL AND shipped_at IS NULL AND cancelled_at IS NULL) OR (stage='shipped' AND paid_at IS NOT NULL AND planned_date IS NOT NULL AND preparing_at IS NOT NULL AND shipped_at IS NOT NULL AND cancelled_at IS NULL) OR (stage='cancelled' AND cancelled_at IS NOT NULL AND paid_at IS NULL AND preparing_at IS NULL AND shipped_at IS NULL AND planned_date IS NULL)), \n\tCONSTRAINT v3_selected_part_time CHECK ((preparing_at IS NULL OR preparing_at>=paid_at) AND (shipped_at IS NULL OR shipped_at>=preparing_at)), \n\tFOREIGN KEY(invoice_id) REFERENCES v3_selected_invoices (id) ON DELETE CASCADE, \n\tFOREIGN KEY(warehouse_id) REFERENCES v3_warehouses (id)\n)")
    op.execute("CREATE FUNCTION v3_selected_header_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF (to_jsonb(NEW)-ARRAY['paid_at','cancelled_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['paid_at','cancelled_at']) OR OLD.paid_at IS NOT NULL OR OLD.cancelled_at IS NOT NULL OR (NEW.paid_at IS NULL AND NEW.cancelled_at IS NULL) THEN RAISE EXCEPTION 'Invalid selected invoice mutation'; END IF; RETURN NEW; END; $$")
    op.execute('CREATE TRIGGER v3_selected_header_immutable BEFORE UPDATE ON v3_selected_invoices FOR EACH ROW EXECUTE FUNCTION v3_selected_header_guard()')
    op.execute("CREATE FUNCTION v3_selected_part_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.invoice_id IS DISTINCT FROM OLD.invoice_id OR NEW.warehouse_id IS DISTINCT FROM OLD.warehouse_id OR NOT ((OLD.stage='invoiced' AND NEW.stage IN ('paid','cancelled')) OR (OLD.stage='paid' AND NEW.stage='preparing') OR (OLD.stage='preparing' AND NEW.stage='shipped')) OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at) OR (OLD.planned_date IS NOT NULL AND NEW.planned_date IS DISTINCT FROM OLD.planned_date) OR (OLD.preparing_at IS NOT NULL AND NEW.preparing_at IS DISTINCT FROM OLD.preparing_at) THEN RAISE EXCEPTION 'Invalid selected part mutation'; END IF; RETURN NEW; END; $$")
    op.execute('CREATE TRIGGER v3_selected_part_immutable BEFORE UPDATE ON v3_selected_parts FOR EACH ROW EXECUTE FUNCTION v3_selected_part_guard()')


def downgrade():
    conn=op.get_bind()
    conn.execute(text("LOCK TABLE v3_selected_invoices, v3_selected_parts IN ACCESS EXCLUSIVE MODE"))
    if conn.scalar(text("SELECT EXISTS (SELECT 1 FROM v3_selected_invoices) OR EXISTS (SELECT 1 FROM v3_selected_parts)")):
        raise RuntimeError("Refusing downgrade while selected invoice records exist")
    op.execute('DROP TABLE v3_selected_parts')
    op.execute('DROP TABLE v3_selected_invoices')
    op.execute('DROP FUNCTION v3_selected_part_guard()')
    op.execute('DROP FUNCTION v3_selected_header_guard()')
