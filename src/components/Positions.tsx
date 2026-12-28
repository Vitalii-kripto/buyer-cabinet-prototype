import type { ReactNode } from 'react';
import type { Item, Product, Warehouse } from '../api';
import { moneyText } from '../order-format';
import './positions.css';
type Props = {
  items: readonly Item[];
  renderActions?: (item: Item) => ReactNode;
  catalogue?: readonly Product[];
  warehouses?: readonly Warehouse[];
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
  return (
    <div className="positions-status-wrap">
      <span className={'positions-status positions-status--' + i.status}>
        {i.status === 'matched'
          ? 'Подобрано'
          : i.status === 'excluded'
            ? 'Исключено'
            : 'В подборе'}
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
}: {
  item: Item;
  product?: Product;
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
      {!p && price !== null && (
        <p className="positions-money">
          Цена: {moneyText(price)} / {i.unit}
        </p>
      )}
      {p?.syntheticOffer && (
        <p className="positions-muted">Предложение складского каталога</p>
      )}
      <Status item={i} />
    </div>
  );
}
function Stock({
  item: i,
  warehouses,
}: {
  item: Item;
  warehouses: readonly Warehouse[];
}) {
  return (
    <div className="positions-stock-grid">
      {warehouses.map((w) => {
        const s = i.allocations.find((a) => a.warehouseId === w.id);
        if (!s) return null;
        return (
          <div key={w.id} className="positions-stock" data-warehouse={w.id}>
            <strong>{w.name}</strong>
            <p className="positions-muted">
              {w.leadBusinessDays} раб. дн. после оплаты
            </p>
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
}: {
  item: Item;
  warehouses: readonly Warehouse[];
}) {
  const selected = i.allocations.filter(
    (a) => a.draft + a.committed + a.shipped > 0,
  );
  const name = (id: string) =>
    warehouses.find((w) => w.id === id)?.name ??
    (id === 'main' ? 'Основной склад' : 'Удалённый склад');
  const lead = (id: string) =>
    warehouses.find((w) => w.id === id)?.leadBusinessDays;
  if (!selected.length) {
    if (i.excluded) return <p className="positions-muted">Остаток исключён</p>;
    const available = i.allocations.filter((a) => a.available > 0);
    const remoteOnly =
      available.length === 1 && available[0].warehouseId === 'remote';
    return (
      <div className="positions-delivery-groups">
        <p className="positions-muted">
          {remoteOnly ? 'На основном складе нет в наличии' : 'Ожидает подбора'}
        </p>
        {available.map((a) => (
          <div key={a.warehouseId}>
            <strong>{name(a.warehouseId)}</strong>
            <p className="positions-muted">
              Возможная поставка: {lead(a.warehouseId) ?? '—'} раб. дн. после
              оплаты
            </p>
          </div>
        ))}
        {!available.length && (
          <p className="positions-muted">Срок уточняется</p>
        )}
      </div>
    );
  }
  return (
    <div className="positions-delivery-groups">
      {selected.map((a) => (
        <div key={a.warehouseId}>
          <strong>{name(a.warehouseId)}</strong>
          <p>
            Выбрано: {a.draft + a.committed + a.shipped} {i.unit} · Отгружено:{' '}
            {a.shipped}
          </p>
          <p className="positions-muted">
            {lead(a.warehouseId) ?? '—'} раб. дн. после оплаты
          </p>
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
}: Props) {
  const employee = !!catalogue && !!warehouses;
  const heading = employee ? 'Складской каталог' : 'Товарные позиции';
  const product = (i: Item) => catalogue?.find((p) => p.id === i.id);
  const sum = (i: Item) =>
    i.lineTotalKopecks === null ? '—' : moneyText(i.lineTotalKopecks);
  return (
    <section className="positions-section" aria-labelledby="positions-heading">
      <div className="positions-heading">
        <h2 id="positions-heading">{heading}</h2>
        <p>
          Позиций: {items.length} · Подобрано:{' '}
          {items.filter((i) => i.status === 'matched').length} · В подборе:{' '}
          {items.filter((i) => i.status === 'pending').length} · Исключено:{' '}
          {items.filter((i) => i.status === 'excluded').length}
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
                        <Stock item={i} warehouses={warehouses!} />
                      ) : (
                        <Delivery item={i} warehouses={warehouses ?? []} />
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
                <ProductInfo item={i} product={product(i)} />
                <Quantity item={i} employee={employee} />
                {employee ? (
                  <Stock item={i} warehouses={warehouses!} />
                ) : (
                  <Delivery item={i} warehouses={warehouses ?? []} />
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
