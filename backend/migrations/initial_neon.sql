DO $buyer_v2_migration$
BEGIN
IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema=current_schema() AND table_name IN ('orders','positions','demo_sessions','history','alembic_version')) THEN RAISE EXCEPTION 'Application schema already exists; stop'; END IF;
CREATE TABLE orders (
	number VARCHAR(32) NOT NULL, 
	payer JSONB NOT NULL, 
	invoice JSONB NOT NULL, 
	currency VARCHAR(3) NOT NULL, 
	source_payment_status VARCHAR(16) NOT NULL, 
	processed_count INTEGER NOT NULL, 
	total_count INTEGER NOT NULL, 
	total_kopecks BIGINT NOT NULL, 
	processing_note TEXT NOT NULL, 
	PRIMARY KEY (number), 
	CONSTRAINT order_training CHECK (currency = 'RUB' AND source_payment_status = 'unpaid'), 
	CONSTRAINT order_counts CHECK (total_count > 0 AND processed_count BETWEEN 0 AND total_count AND total_kopecks >= 0)
);
CREATE TABLE demo_sessions (
	id UUID NOT NULL, 
	order_number VARCHAR(32) NOT NULL, 
	reader_hash VARCHAR(64) NOT NULL, 
	employee_hash VARCHAR(64) NOT NULL, 
	stage VARCHAR(16) NOT NULL, 
	revision INTEGER NOT NULL, 
	expires_at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT session_stage CHECK (stage IN ('received','matching','offer','invoiced','paid','preparing','shipped')), 
	CONSTRAINT session_revision CHECK (revision BETWEEN 0 AND 6), 
	CONSTRAINT session_distinct_capabilities CHECK (reader_hash <> employee_hash), 
	FOREIGN KEY(order_number) REFERENCES orders (number), 
	UNIQUE (reader_hash), 
	UNIQUE (employee_hash)
);
CREATE INDEX ix_demo_sessions_expires_at ON demo_sessions (expires_at);
CREATE TABLE positions (
	order_number VARCHAR(32) NOT NULL, 
	id INTEGER NOT NULL, 
	client_name TEXT NOT NULL, 
	supplier_name TEXT, 
	supplier_sku TEXT, 
	quantity INTEGER NOT NULL, 
	unit TEXT NOT NULL, 
	unit_price_kopecks BIGINT, 
	shipping_eta TEXT, 
	status VARCHAR(16) NOT NULL, 
	PRIMARY KEY (order_number, id), 
	CONSTRAINT position_quantity CHECK (id > 0 AND quantity > 0), 
	CONSTRAINT position_offer CHECK ((status = 'pending' AND supplier_name IS NULL AND supplier_sku IS NULL AND unit_price_kopecks IS NULL AND shipping_eta IS NULL) OR (status = 'matched' AND supplier_name IS NOT NULL AND supplier_sku IS NOT NULL AND unit_price_kopecks IS NOT NULL AND unit_price_kopecks >= 0)), 
	FOREIGN KEY(order_number) REFERENCES orders (number)
);
CREATE TABLE history (
	session_id UUID NOT NULL, 
	revision INTEGER NOT NULL, 
	stage VARCHAR(16) NOT NULL, 
	at TIMESTAMP WITH TIME ZONE NOT NULL, 
	PRIMARY KEY (session_id, revision), 
	CONSTRAINT history_stage CHECK (stage IN ('received','matching','offer','invoiced','paid','preparing','shipped')), 
	CONSTRAINT history_revision CHECK (revision BETWEEN 0 AND 6), 
	FOREIGN KEY(session_id) REFERENCES demo_sessions (id) ON DELETE CASCADE
);
CREATE FUNCTION reject_template_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Canonical template is immutable'; END; $$;
CREATE TRIGGER immutable_orders BEFORE UPDATE OR DELETE ON orders FOR EACH ROW EXECUTE FUNCTION reject_template_mutation();
CREATE TRIGGER immutable_positions BEFORE UPDATE OR DELETE ON positions FOR EACH ROW EXECUTE FUNCTION reject_template_mutation();
CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY);
INSERT INTO alembic_version (version_num) VALUES ('0001');
INSERT INTO orders (number,payer,invoice,currency,source_payment_status,processed_count,total_count,total_kopecks,processing_note) VALUES ('853933','{"name":"ООО Учебный покупатель","inn":"0000000000","kpp":"000000000","address":"Учебный адрес, дом 0","email":"buyer@example.com","isFictional":true,"note":"Вымышленные учебные реквизиты. Не для реальных платежей."}'::jsonb,'{"number":"DEMO-853933","filename":"invoice-demo.pdf","url":"/materials/invoice-demo.pdf","isTraining":true,"note":"Учебный счёт. Не для реальных платежей."}'::jsonb,'RUB','unpaid',9,10,13178600,'Девять позиций подобраны, одна ожидает подбора. Статусы и их представление покупателю продумайте самостоятельно.');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',1,'Труба НПВХ для наружной канализации SN4 Ду110, 3 м','Труба ПВХ Sinikon DN110×3,2 SN4, 3000 мм','DEMO-001',8,'шт.',203800,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',2,'Труба НПВХ SN4 Ду110, 2 м','Труба ПВХ для наружной канализации DN110 SN4, 2000 мм','DEMO-002',32,'шт.',90500,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',3,'Отвод DN110 45°','Отвод ПВХ для наружной канализации DN110, 45°','DEMO-003',12,'шт.',41000,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',4,'Отвод DN110 87°','Отвод ПВХ для наружной канализации DN110, 87°','DEMO-004',10,'шт.',45500,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',5,'Тройник DN110 45°','Тройник ПВХ для наружной канализации DN110, 45°','DEMO-005',6,'шт.',98000,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',6,'Муфта DN110','Муфта ПВХ соединительная для наружной канализации DN110','DEMO-006',14,'шт.',26500,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',7,'Заглушка DN110','Заглушка ПВХ для наружной канализации DN110','DEMO-007',8,'шт.',19000,'2-3 рабочих дня после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',8,'Труба DN160, 3 м','Труба ПВХ для наружной канализации DN160 SN4, 3000 мм','DEMO-008',10,'шт.',487000,'5-7 рабочих дней после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',9,'Клапан обратный DN110','Клапан обратный канализационный DN110','DEMO-009',2,'шт.',862100,'5-7 рабочих дней после оплаты','matched');
INSERT INTO positions (order_number,id,client_name,supplier_name,supplier_sku,quantity,unit,unit_price_kopecks,shipping_eta,status) VALUES ('853933',10,'Тройник DN160/110 45°',NULL,NULL,4,'шт.',NULL,NULL,'pending');
IF (SELECT count(*) FROM positions) <> 10 OR (SELECT sum(quantity*unit_price_kopecks) FROM positions) <> 13178600 OR (SELECT count(*) FROM positions WHERE status='matched') <> 9 THEN RAISE EXCEPTION 'Seed verification failed'; END IF;
END;
$buyer_v2_migration$;
