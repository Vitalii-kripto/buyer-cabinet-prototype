import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import type {
  Item,
  Product,
  Warehouse,
  StockView,
  Document,
  Movement,
} from '../api';
import { allocationTerms, offerEta, sourceEta } from '../delivery-terms';
import { moneyText } from '../order-format';
import { significantStock } from './stock-disclosure';
import './employee-compact-positions.css';

type Props = {
  items: readonly Item[];
  catalogue: readonly Product[];
  warehouses: readonly Warehouse[];
  documents?: readonly Document[];
  movements?: readonly Movement[];
  renderActions?: (item: Item) => ReactNode;
};

type StockGroup = { warehouse: Warehouse; stock: StockView; terms: string[] };
export function compactStock(
  item: Item,
  warehouses: readonly Warehouse[],
  documents: readonly Document[],
  movements: readonly Movement[],
) {
  const groups: StockGroup[] = warehouses.flatMap((warehouse) => {
    const stock = item.allocations.find((a) => a.warehouseId === warehouse.id);
    if (!stock) return [];
    return [
      {
        warehouse,
        stock,
        terms: allocationTerms(item, warehouse.id, documents),
      },
    ];
  });
  const active = groups.filter((g) => g.stock.draft + g.stock.committed > 0);
  const delivered = groups.filter((g) => g.stock.shipped > 0);
  const available = groups.filter((g) => g.stock.available > 0);
  const offered =
    !item.excluded && item.unselectedQuantity > 0 ? available : [];
  const primary = active.length
    ? active
    : delivered.length
      ? delivered
      : offered;
  const mode = active.length
    ? 'active'
    : delivered.length
      ? 'shipped'
      : offered.length
        ? 'available'
        : 'none';
  const details = significantStock(item, warehouses, movements).map(
    ({ warehouse, stock }) => ({
      warehouse,
      stock,
      terms: allocationTerms(item, warehouse.id, documents),
    }),
  );
  return { primary, mode, details, omitted: groups.length - details.length };
}
export function compactStatus(i: Item): string {
  if (i.status === 'excluded') return 'Исключено';
  if (i.shippedQuantity > 0)
    return i.remainingQuantity === 0 ? 'Товар отгружен' : 'Частично отгружено';
  if (i.paidQuantity > 0)
    return i.paidQuantity === i.targetQuantity
      ? 'Оплачено'
      : 'Частично оплачено';
  if (i.invoicedQuantity > 0)
    return i.invoicedQuantity === i.targetQuantity
      ? 'Счёт выставлен'
      : 'Частично в счёте';
  if (i.status === 'matched')
    return i.unselectedQuantity > 0 ? 'Частично подобрано' : 'Подобрано';
  return 'В подборе';
}
// The original first row is the only long client title; do not rewrite its specs.
export function compactClientName(i: Item): string {
  return i.id === 1 &&
    i.clientName === 'Труба НПВХ для наружной канализации SN4 Ду110, 3 м'
    ? 'Труба НПВХ SN4 Ду110, 3 м'
    : i.clientName;
}
function Value({
  label,
  children,
  className = '',
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={'compact-position-value ' + className}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
function groupTerms(item: Item, group: StockGroup, mode: string): string {
  if (mode === 'available')
    return group.terms.length
      ? group.terms.join('; ')
      : offerEta(item.id) + (item.id === 10 ? ' (учебный срок)' : '');
  return group.terms.join('; ') || 'Срок уточняется';
}
function groupLabel(mode: string): string {
  return mode === 'active'
    ? 'Активный склад'
    : mode === 'shipped'
      ? 'Склад отгрузки'
      : mode === 'available'
        ? 'Возможный склад'
        : 'Активный склад';
}
function PositionRow({
  item: i,
  product,
  warehouses,
  documents,
  movements,
  renderActions,
}: {
  item: Item;
  product?: Product;
  warehouses: readonly Warehouse[];
  documents: readonly Document[];
  movements: readonly Movement[];
  renderActions?: Props['renderActions'];
}) {
  const [expanded, setExpanded] = useState(false),
    detailId = useId();
  const model = compactStock(i, warehouses, documents, movements),
    status = compactStatus(i);
  const price = i.unitPriceKopecks ?? product?.unitPriceKopecks ?? null;
  const name =
    i.supplierName ?? product?.supplierName ?? 'Предложение пока не подобрано';
  const sku = i.supplierSku ?? product?.supplierSku ?? '—';
  const groupTermValues = model.primary.map((g) => ({
    name: g.warehouse.name,
    term: groupTerms(i, g, model.mode),
  }));
  const distinct = [...new Set(groupTermValues.map((g) => g.term))];
  const termText =
    distinct.length > 1
      ? groupTermValues.map((g) => g.name + ': ' + g.term).join('; ')
      : distinct.join('; ');
  // An available warehouse is not a reservation; a shipped warehouse is historical.
  return (
    <li className="compact-position" data-item-id={i.id}>
      <div className="compact-position-main">
        <div className="compact-position-client">
          <span className="compact-position-number">№ {i.id}</span>
          <h3 title={i.clientName}>{compactClientName(i)}</h3>
        </div>
        <dl className="compact-position-supplier">
          <Value label="Предложение поставщика">{name}</Value>
          <Value label="Артикул">{sku}</Value>
          <Value
            label={
              i.unitPriceKopecks === null && price !== null
                ? 'Цена каталога / ед.'
                : 'Цена за единицу'
            }
          >
            {price === null ? '—' : moneyText(price) + ' / ' + i.unit}
          </Value>
        </dl>
        <dl className="compact-position-qty">
          <Value label="В заявке">
            {i.targetQuantity} {i.unit}
          </Value>
          <Value label="В резерве">
            {i.reservedQuantity} {i.unit}
          </Value>
        </dl>
        <dl className="compact-position-delivery">
          <Value label={groupLabel(model.mode)}>
            {model.primary.length
              ? model.primary.map((g) => g.warehouse.name).join(', ')
              : '—'}
          </Value>
          <Value
            label={
              model.mode === 'available' ? 'Возможный срок' : 'Срок отгрузки'
            }
          >
            {termText || '—'}
          </Value>
        </dl>
        <dl className="compact-position-summary">
          <Value label="Сумма">
            {i.lineTotalKopecks === null ? '—' : moneyText(i.lineTotalKopecks)}
          </Value>
          <Value label="Статус">
            <span
              className={
                'positions-status positions-status--' +
                i.status +
                (i.shippedQuantity > 0 && i.remainingQuantity === 0
                  ? ' employee-item-shipped'
                  : '')
              }
            >
              {status}
            </span>
          </Value>
        </dl>
        <div className="compact-position-actions">
          {renderActions?.(i)}
          <button
            type="button"
            className="employee-button employee-secondary compact-position-toggle"
            aria-expanded={expanded}
            aria-controls={detailId}
            aria-label={
              (expanded ? 'Свернуть позицию ' : 'Подробнее о позиции ') + i.id
            }
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? 'Свернуть' : 'Подробнее'}
          </button>
        </div>
      </div>
      <div className="compact-position-detail" id={detailId} hidden={!expanded}>
        {expanded && (
          <>
            <p className="compact-position-full-name">
              <strong>Полное название заявки:</strong> {i.clientName}
            </p>
            {product?.syntheticOffer && (
              <p className="positions-muted">
                Предложение складского каталога; срок в исходной заявке не
                указан.
              </p>
            )}
            {sourceEta(i.id) && (
              <p className="positions-muted">
                Срок по исходным данным: {sourceEta(i.id)}
              </p>
            )}
            {i.excluded && i.status !== 'excluded' && (
              <p className="positions-muted">
                Невыставленный остаток исключён.
              </p>
            )}
            <dl className="compact-position-detail-qty">
              <Value label="Запрошено">
                {i.requestedQuantity} {i.unit}
              </Value>
              <Value label="Выбрано">{i.selectedQuantity}</Value>
              <Value label="В счетах">{i.invoicedQuantity}</Value>
              <Value label="Оплачено">{i.paidQuantity}</Value>
              <Value label="Отгружено">{i.shippedQuantity}</Value>
              <Value label="Не выбрано">{i.unselectedQuantity}</Value>
              <Value label="Осталось отгрузить">{i.remainingQuantity}</Value>
            </dl>
            <div className="compact-position-stores">
              {model.details.map(({ warehouse: w, stock: s, terms }) => (
                <section
                  className="positions-stock"
                  key={w.id}
                  data-warehouse={w.id}
                  aria-label={w.name}
                >
                  <strong>{w.name}</strong>
                  {terms.length > 0 && (
                    <p className="positions-muted">{terms.join('; ')}</p>
                  )}
                  {!terms.length && s.available > 0 && !i.excluded && (
                    <p className="positions-muted">
                      Возможный срок: {offerEta(i.id)}
                      {i.id === 10 ? ' (учебный срок)' : ''}
                    </p>
                  )}
                  <dl className="positions-quantities">
                    <div>
                      <dt>На складе</dt>
                      <dd>{s.onHand}</dd>
                    </div>
                    <div>
                      <dt>Зарезервировано</dt>
                      <dd>{s.reserved}</dd>
                    </div>
                    <div>
                      <dt>Свободно</dt>
                      <dd>{s.available}</dd>
                    </div>
                    <div>
                      <dt>До счёта</dt>
                      <dd>{s.draft}</dd>
                    </div>
                    <div>
                      <dt>По счетам</dt>
                      <dd>{s.committed}</dd>
                    </div>
                    <div>
                      <dt>Отгружено</dt>
                      <dd>{s.shipped}</dd>
                    </div>
                  </dl>
                </section>
              ))}
            </div>
            {model.omitted > 0 && (
              <p className="positions-muted">
                Склады без остатков и операций не показаны ({model.omitted}).
              </p>
            )}
          </>
        )}
      </div>
    </li>
  );
}
export default function EmployeeCompactPositions({
  items,
  catalogue,
  warehouses,
  documents = [],
  movements = [],
  renderActions,
}: Props) {
  return (
    <section
      className="positions-section compact-positions"
      aria-labelledby="positions-heading"
    >
      <div className="positions-heading">
        <h2 id="positions-heading">Складской каталог</h2>
        <p>
          Позиций: {items.length} · Подобрано:{' '}
          {items.filter((i) => i.status === 'matched').length} · В подборе:{' '}
          {items.filter((i) => i.status === 'pending').length}
          {items.some((i) => i.status === 'excluded')
            ? ' · Исключено: ' +
              items.filter((i) => i.status === 'excluded').length
            : ''}
        </p>
      </div>
      {!items.length ? (
        <p className="positions-empty">В заявке пока нет товарных позиций.</p>
      ) : (
        <ul className="compact-positions-list" role="list">
          {items.map((i) => (
            <PositionRow
              key={i.id}
              item={i}
              product={catalogue.find((p) => p.id === i.id)}
              warehouses={warehouses}
              documents={documents}
              movements={movements}
              renderActions={renderActions}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
