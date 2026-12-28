import type { ReactNode } from 'react';
import { CheckCircle, Clock } from 'lucide-react';
import { moneyText } from '../order-format';
import type { Item } from '../types';
import './positions.css';

function PositionStatus({ status }: { status: Item['status'] }) {
  const matched = status === 'matched';
  const Icon = matched ? CheckCircle : Clock;
  return (
    <span className={`positions-status positions-status--${status}`}>
      <Icon size={16} aria-hidden="true" focusable="false" />
      {matched ? 'Подобрано' : 'В подборе'}
    </span>
  );
}

function Supplier({ item }: { item: Item }) {
  return (
    <div className="positions-supplier">
      {item.supplierName === null ? (
        <p className="positions-muted">Предложение пока не подобрано</p>
      ) : (
        <p>{item.supplierName}</p>
      )}
      {item.supplierSku !== null && (
        <p className="positions-sku">Артикул: {item.supplierSku}</p>
      )}
    </div>
  );
}

function Amount({
  value,
  missingLabel,
}: {
  value: number | null;
  missingLabel: string;
}) {
  return value === null ? (
    <span className="positions-muted">
      <span aria-hidden="true">—</span>
      <span className="positions-sr-only">{missingLabel}</span>
    </span>
  ) : (
    <span className="positions-money">{moneyText(value)}</span>
  );
}

function UnitPrice({ item }: { item: Item }) {
  return (
    <Amount
      value={item.unitPriceKopecks}
      missingLabel="Цена ещё не определена"
    />
  );
}

function LineTotal({ item }: { item: Item }) {
  return (
    <Amount
      value={item.lineTotalKopecks}
      missingLabel="Сумма ещё не определена"
    />
  );
}

function Shipping({ item }: { item: Item }) {
  return item.shippingEta === null ? (
    <span className="positions-muted">Не определён</span>
  ) : (
    item.shippingEta
  );
}

type PositionsProps = {
  items: readonly Item[];
  renderActions?: (item: Item) => ReactNode;
};

function PositionsTable({ items, renderActions }: PositionsProps) {
  return (
    <div className="positions-desktop">
      <table className="positions-table">
        <caption className="positions-sr-only">
          Сопоставление товаров заявки с предложением поставщика
        </caption>
        <colgroup>
          <col className="positions-col-id" />
          <col />
          <col />
          <col className="positions-col-qty" />
          <col className="positions-col-price" />
          <col className="positions-col-total" />
          <col className="positions-col-shipping" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">№</th>
            <th scope="col">Ваша позиция</th>
            <th scope="col">Предложенный товар</th>
            <th scope="col" className="positions-number">
              Кол-во
            </th>
            <th scope="col" className="positions-number">
              Цена за ед.
            </th>
            <th scope="col" className="positions-number">
              Сумма
            </th>
            <th scope="col">Отгрузка</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} data-item-id={item.id}>
              <th scope="row" className="positions-row-id">
                {item.id}
              </th>
              <td>
                {item.clientName}
                {renderActions && (
                  <div className="positions-row-actions">
                    {renderActions(item)}
                  </div>
                )}
              </td>
              <td>
                <Supplier item={item} />
                <PositionStatus status={item.status} />
              </td>
              <td className="positions-number">
                {item.quantity} {item.unit}
              </td>
              <td className="positions-number">
                <UnitPrice item={item} />
              </td>
              <td className="positions-number positions-total">
                <LineTotal item={item} />
              </td>
              <td>
                <Shipping item={item} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PositionCards({ items, renderActions }: PositionsProps) {
  return (
    <ul className="positions-mobile" role="list">
      {items.map((item) => (
        <li key={item.id} data-item-id={item.id} className="positions-card">
          <div className="positions-card-header">
            <h3>Позиция {String(item.id).padStart(2, '0')}</h3>
            <PositionStatus status={item.status} />
          </div>
          <dl className="positions-names">
            <div>
              <dt>Ваша позиция</dt>
              <dd>{item.clientName}</dd>
            </div>
            <div>
              <dt>Предложенный товар</dt>
              <dd>
                <Supplier item={item} />
              </dd>
            </div>
          </dl>
          <dl className="positions-details">
            <div>
              <dt>Количество</dt>
              <dd className="positions-quantity">
                {item.quantity} {item.unit}
              </dd>
            </div>
            <div>
              <dt>Цена за ед.</dt>
              <dd>
                <UnitPrice item={item} />
              </dd>
            </div>
            <div>
              <dt>Сумма</dt>
              <dd className="positions-total">
                <LineTotal item={item} />
              </dd>
            </div>
            <div className="positions-shipping">
              <dt>Отгрузка</dt>
              <dd>
                <Shipping item={item} />
              </dd>
            </div>
          </dl>
          {renderActions && (
            <div className="positions-row-actions">{renderActions(item)}</div>
          )}
        </li>
      ))}
    </ul>
  );
}

export default function Positions({ items, renderActions }: PositionsProps) {
  const matched = items.filter((item) => item.status === 'matched').length;
  const pending = items.length - matched;
  return (
    <section className="positions-section" aria-labelledby="positions-heading">
      <div className="positions-heading">
        <h2 id="positions-heading">Товарные позиции</h2>
        <p>
          {items.length} позиций · {matched} подобрано · {pending} в подборе
        </p>
      </div>
      {items.length === 0 ? (
        <p className="positions-empty">В заявке пока нет товарных позиций.</p>
      ) : (
        <>
          {items.some(
            (item) =>
              item.unitPriceKopecks === null || item.lineTotalKopecks === null,
          ) && (
            <p className="positions-note">
              — означает, что цена или сумма ещё не определена.
            </p>
          )}
          <PositionsTable items={items} renderActions={renderActions} />
          <PositionCards items={items} renderActions={renderActions} />
        </>
      )}
    </section>
  );
}
