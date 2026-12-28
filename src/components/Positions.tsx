import type { ReactNode } from 'react';
import type { Item, Product, Warehouse, Document, WarehouseId } from '../api';
import { sourceEta, offerEta, allocationTerms } from '../delivery-terms';
import { moneyText } from '../order-format';
import './positions.css';
type Props = {
  items: readonly Item[];
  renderActions?: (item: Item) => ReactNode;
  catalogue?: readonly Product[];
  warehouses?: readonly Warehouse[];
  documents?: readonly Document[];
};
function Quantity({ item: i, employee }: { item: Item; employee: boolean }) {
  if (!employee) {
    return (
      <div className="positions-quantities positions-quantities-buyer">
        <strong className="positions-quantity-main">
          {i.targetQuantity} {i.unit}
        </strong>
        {i.requestedQuantity !== i.targetQuantity && (
          <span>
            Запрошено: {i.requestedQuantity} {i.unit}
          </span>
        )}
        {i.selectedQuantity > 0 && i.selectedQuantity !== i.targetQuantity && (
          <span>
            Подобрано: {i.selectedQuantity} {i.unit}
          </span>
        )}
      </div>
    );
  }
  return (
    <dl className="positions-quantities">
      <div>
        <dt>Запрошено</dt>
        <dd>
          {i.requestedQuantity} {i.unit}
        </dd>
      </div>
      <div>
        <dt>В заявке</dt>
        <dd>{i.targetQuantity}</dd>
      </div>
      <div>
        <dt>Выбрано</dt>
        <dd>{i.selectedQuantity}</dd>
      </div>
      <div>
        <dt>В резерве</dt>
        <dd>{i.reservedQuantity}</dd>
      </div>
      <div>
        <dt>В счетах</dt>
        <dd>{i.invoicedQuantity}</dd>
      </div>
      <div>
        <dt>Оплачено</dt>
        <dd>{i.paidQuantity}</dd>
      </div>
      <div>
        <dt>Отгружено</dt>
        <dd>{i.shippedQuantity}</dd>
      </div>
      <div>
        <dt>Не выбрано</dt>
        <dd>{i.unselectedQuantity}</dd>
      </div>
      <div>
        <dt>Осталось отгрузить</dt>
        <dd>{i.remainingQuantity}</dd>
      </div>
    </dl>
  );
}
function Status({ item: i }: { item: Item }) {
  const shipped =
    i.shippedQuantity > 0 &&
    i.remainingQuantity === 0 &&
    i.status !== 'excluded';
  const label =
    i.status === 'excluded'
      ? 'Исключено'
      : shipped
        ? 'Товар отгружен'
        : i.shippedQuantity > 0
          ? 'Частично отгружено'
          : i.paidQuantity > 0
            ? i.paidQuantity === i.targetQuantity
              ? 'Оплачено'
              : 'Частично оплачено'
            : i.invoicedQuantity > 0
              ? i.invoicedQuantity === i.targetQuantity
                ? 'Счёт выставлен'
                : 'Частично в счёте'
              : i.status === 'matched'
                ? i.unselectedQuantity > 0
                  ? 'Частично подобрано'
                  : 'Подобрано'
                : 'В подборе';
  return (
    <div className="positions-status-wrap">
      <span
        className={
          'positions-status positions-status--' +
          i.status +
          (shipped ? ' buyer-item-shipped' : '')
        }
      >
        {label}
      </span>
      {i.excluded && i.status !== 'excluded' && (
        <span className="positions-muted">Невыставленный остаток исключён</span>
      )}
    </div>
  );
}
function ProductInfo({
  item: i,
  product: p,
  showStatus = true,
}: {
  item: Item;
  product?: Product;
  showStatus?: boolean;
}) {
  const name = p?.supplierName ?? i.supplierName,
    sku = p?.supplierSku ?? i.supplierSku,
    price = p?.unitPriceKopecks ?? i.unitPriceKopecks;
  return (
    <div className="positions-supplier">
      <p>{name ?? 'Предложение пока не подобрано'}</p>
      {sku && <p className="positions-sku">Артикул: {sku}</p>}
      {p && (
        <p className="positions-money">
          Цена каталога: {moneyText(p.unitPriceKopecks)} / {p.unit}
        </p>
      )}
      {!p && price === null && <p className="positions-muted">Цена: —</p>}
      {!p && price !== null && (
        <p className="positions-money">
          Цена: {moneyText(price)} / {i.unit}
        </p>
      )}
      {p?.syntheticOffer && (
        <p className="positions-muted">Предложение складского каталога</p>
      )}
      {showStatus && <Status item={i} />}
    </div>
  );
}
function PotentialTerm({ item }: { item: Item }) {
  const source = sourceEta(item.id);
  if (item.id === 10)
    return (
      <p className="positions-muted">
        Срок в исходной заявке не указан. Возможная отгрузка:{' '}
        {offerEta(item.id)} (учебный срок)
      </p>
    );
  return (
    <p className="positions-muted">
      {source ? 'Срок по исходным данным: ' + source : 'Срок уточняется'}
    </p>
  );
}

function AllocatedTerms({
  item,
  warehouseId,
  documents,
}: {
  item: Item;
  warehouseId: WarehouseId;
  documents: readonly Document[];
}) {
  const terms = allocationTerms(item, warehouseId, documents);
  const draft =
    item.allocations.find((a) => a.warehouseId === warehouseId)?.draft ?? 0;
  const draftTerm = offerEta(item.id);
  const issued = documents.some(
    (d) =>
      d.stage !== 'cancelled' &&
      d.lines.some((l) => l.id === item.id && l.warehouseId === warehouseId),
  );
  return (
    <div className="positions-delivery-terms">
      {terms.map((term) => (
        <p key={term} className="positions-muted">
          {terms.length === 1
            ? ''
            : draft > 0 && term === draftTerm
              ? issued &&
                documents.some(
                  (d) =>
                    d.stage !== 'cancelled' &&
                    d.lines.some(
                      (l) =>
                        l.id === item.id &&
                        l.warehouseId === warehouseId &&
                        l.shippingEta === term,
                    ),
                )
                ? 'Резерв и счёт: '
                : 'Резерв: '
              : 'По счёту: '}
          {term}
        </p>
      ))}
    </div>
  );
}
function Stock({
  item: i,
  warehouses,
  documents,
}: {
  item: Item;
  warehouses: readonly Warehouse[];
  documents: readonly Document[];
}) {
  return (
    <div
      className={
        'positions-stock-grid' +
        (warehouses.length === 3 ? ' positions-three-stores' : '')
      }
    >
      {warehouses.map((w) => {
        const s = i.allocations.find((a) => a.warehouseId === w.id);
        if (!s) return null;
        return (
          <div key={w.id} className="positions-stock" data-warehouse={w.id}>
            <strong>{w.name}</strong>
            {s.draft + s.committed + s.shipped > 0 ? (
              <AllocatedTerms
                item={i}
                warehouseId={w.id}
                documents={documents}
              />
            ) : s.available > 0 && !i.excluded ? (
              <PotentialTerm item={i} />
            ) : null}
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
          </div>
        );
      })}
    </div>
  );
}
function Delivery({
  item: i,
  warehouses,
  documents,
}: {
  item: Item;
  warehouses: readonly Warehouse[];
  documents: readonly Document[];
}) {
  const selected = i.allocations.filter(
    (a) => a.draft + a.committed + a.shipped > 0,
  );
  const name = (id: string) =>
    warehouses.find((w) => w.id === id)?.name ??
    (id === 'main' || id === 'fast'
      ? 'Основной склад'
      : id === 'regional'
        ? 'Региональный склад'
        : 'Удалённый склад');
  if (!selected.length) {
    if (i.excluded) return <p className="positions-muted">Остаток исключён</p>;
    const available = i.allocations.filter((a) => a.available > 0);
    const remoteOnly =
      available.length === 1 &&
      ['remote', 'long'].includes(available[0].warehouseId);
    return (
      <div className="positions-delivery-groups">
        <p className="positions-muted">
          {remoteOnly ? 'На основном складе нет в наличии' : 'Ожидает подбора'}
        </p>
        {available.map((a) => (
          <strong key={a.warehouseId}>{name(a.warehouseId)}</strong>
        ))}
        {available.length > 0 ? (
          <PotentialTerm item={i} />
        ) : (
          <p className="positions-muted">
            Нет доступного остатка. Срок уточняется.
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="positions-delivery-groups">
      {selected.map((a) => (
        <div key={a.warehouseId}>
          <strong>{name(a.warehouseId)}</strong>
          {selected.length > 1 && (
            <p>
              {a.draft + a.committed + a.shipped} {i.unit}
            </p>
          )}
          {a.shipped > 0 && i.remainingQuantity > 0 && (
            <p>
              Отгружено: {a.shipped} {i.unit}
            </p>
          )}
          <AllocatedTerms
            item={i}
            warehouseId={a.warehouseId}
            documents={documents}
          />
        </div>
      ))}
    </div>
  );
}
export default function Positions({
  items,
  renderActions,
  catalogue,
  warehouses,
  documents = [],
}: Props) {
  const employee = !!catalogue && !!warehouses;
  const excluded = items.filter((i) => i.status === 'excluded').length;
  const heading = employee ? 'Складской каталог' : 'Товарные позиции';
  const product = (i: Item) => catalogue?.find((p) => p.id === i.id);
  const sum = (i: Item) =>
    i.lineTotalKopecks === null ? '—' : moneyText(i.lineTotalKopecks);
  return (
    <section className="positions-section" aria-labelledby="positions-heading">
      <div className="positions-heading">
        <h2 id="positions-heading">{heading}</h2>
        <p>
          Позиций: {items.length}
          {(employee || excluded > 0) && ' · Исключено: ' + excluded}
        </p>
      </div>
      {items.length === 0 ? (
        <p className="positions-empty">В заявке пока нет товарных позиций.</p>
      ) : (
        <>
          <div className="positions-desktop">
            <table
              className={
                'positions-table positions-table-v3' +
                (employee ? ' positions-catalogue' : '')
              }
            >
              <caption className="positions-sr-only">{heading}</caption>
              <thead>
                <tr>
                  <th scope="col" className="positions-col-id">
                    №
                  </th>
                  <th scope="col">Товар заявки</th>
                  <th scope="col">Предложение поставщика</th>
                  <th scope="col">Количество</th>
                  <th scope="col">
                    {employee ? 'Остатки и резервы' : 'Отгрузка'}
                  </th>
                  <th scope="col" className="positions-col-total">
                    Сумма выбранного
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.id} data-item-id={i.id}>
                    <th scope="row" className="positions-row-id">
                      {i.id}
                    </th>
                    <td>
                      {i.clientName}
                      {renderActions && (
                        <div className="positions-row-actions">
                          {renderActions(i)}
                        </div>
                      )}
                    </td>
                    <td>
                      <ProductInfo item={i} product={product(i)} />
                    </td>
                    <td>
                      <Quantity item={i} employee={employee} />
                    </td>
                    <td>
                      {employee ? (
                        <Stock
                          item={i}
                          warehouses={warehouses!}
                          documents={documents}
                        />
                      ) : (
                        <Delivery
                          item={i}
                          warehouses={warehouses ?? []}
                          documents={documents}
                        />
                      )}
                    </td>
                    <td className="positions-total">{sum(i)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="positions-mobile" role="list">
            {items.map((i) => (
              <li key={i.id} data-item-id={i.id} className="positions-card">
                <div className="positions-card-header">
                  <h3>Позиция {i.id}</h3>
                  <Status item={i} />
                </div>
                <strong>{i.clientName}</strong>
                <ProductInfo item={i} product={product(i)} showStatus={false} />
                <Quantity item={i} employee={employee} />
                {employee ? (
                  <Stock
                    item={i}
                    warehouses={warehouses!}
                    documents={documents}
                  />
                ) : (
                  <Delivery
                    item={i}
                    warehouses={warehouses ?? []}
                    documents={documents}
                  />
                )}
                <p className="positions-total">Сумма выбранного: {sum(i)}</p>
                {renderActions && (
                  <div className="positions-row-actions">
                    {renderActions(i)}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
