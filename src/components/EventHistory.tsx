import type { Snapshot, HistoryEntry } from '../api';
import { displayDate, warehouseName, batchLabels } from '../presentation';
import { moneyText } from '../order-format';
function describe(s: Snapshot, e: HistoryEntry): string {
  switch (e.type) {
    case 'created':
      return 'Заявка открыта';
    case 'selection_started':
      return 'Начат подбор товаров';
    case 'selection_changed': {
      const p = s.catalogue.find((p) => p.id === e.details.productId);
      const describe = (d: typeof e.details.before) =>
        'Количество: ' +
        d.targetQuantity +
        (d.excluded ? ' · остаток исключён' : '') +
        ' · ' +
        d.allocations
          .filter((a) => a.quantity > 0)
          .map((a) => warehouseName(s, a.warehouseId) + ': ' + a.quantity)
          .join('; ');
      return (
        (p?.clientName ?? 'Позиция') +
        ' — изменён подбор. Было: ' +
        describe(e.details.before) +
        '. Стало: ' +
        describe(e.details.after) +
        '.'
      );
    }
    case 'invoice_issued':
      return (
        'Счёт выставлен: ' +
        warehouseName(s, e.details.warehouseId) +
        ' · ' +
        e.details.number +
        ' · ' +
        moneyText(e.details.totalKopecks)
      );
    case 'payment_recorded':
    case 'preparation_started':
    case 'shipment_recorded':
    case 'invoice_cancelled':
      return (
        batchLabels[e.details.to] +
        ': ' +
        warehouseName(s, e.details.warehouseId) +
        ' · ' +
        (s.documents.find((d) => d.documentId === e.details.documentId)
          ?.number ?? 'Счёт') +
        ' · ' +
        moneyText(e.details.totalKopecks)
      );
    case 'selected_invoice_issued':
      return (
        'Единый счёт выставлен: ' +
        e.details.number +
        ' · ' +
        e.details.warehouseIds.map((id) => warehouseName(s, id)).join(', ') +
        ' · ' +
        moneyText(e.details.totalKopecks)
      );
    case 'selected_payment_recorded':
    case 'selected_invoice_cancelled':
      return (
        (e.type === 'selected_payment_recorded'
          ? 'Оплата всего счёта отмечена: '
          : 'Единый счёт отозван: ') +
        (s.documents.find((d) => d.documentId === e.details.documentId)
          ?.number ?? 'Счёт') +
        ' · ' +
        moneyText(e.details.totalKopecks)
      );
    case 'selected_preparation_started':
    case 'selected_shipment_recorded':
      return (
        batchLabels[e.details.to] +
        ': ' +
        warehouseName(s, e.details.warehouseId) +
        ' · ' +
        (s.documents.find((d) => d.documentId === e.details.documentId)
          ?.number ?? 'Счёт') +
        ' · ' +
        moneyText(e.details.totalKopecks)
      );
    case 'workspace_reset':
      return 'Начата обработка новой заявки';
  }
}
export default function EventHistory({
  snapshot: s,
  employee = false,
}: {
  snapshot: Snapshot;
  employee?: boolean;
}) {
  const movementLabels = {
    reserve: 'Резервирование',
    release: 'Освобождение резерва',
    commit: 'Включение в счёт',
    ship: 'Отгрузка',
    reset_release: 'Освобождение при новой обработке',
  };
  return (
    <section
      className="cabinet-panel cabinet-history"
      aria-label="История заявки"
    >
      <details>
        <summary>История заявки · {s.history.length}</summary>
        <ol className="cabinet-history-list">
          {s.history.map((e) => (
            <li key={e.revision}>
              <strong>{describe(s, e)}</strong>
              <p>
                <time dateTime={e.at}>{displayDate(e.at)}</time>
              </p>
            </li>
          ))}
        </ol>
      </details>
      {employee && (
        <details>
          <summary>Движения товаров · {s.movements.length}</summary>
          <ol className="cabinet-history-list">
            {s.movements.map((m) => (
              <li key={m.id}>
                <strong>
                  {movementLabels[m.type]} · {warehouseName(s, m.warehouseId)} ·{' '}
                  {s.catalogue.find((p) => p.id === m.productId)?.clientName}
                </strong>
                <p>
                  Количество: {m.quantity} · Остаток: {m.before.onHand} →{' '}
                  {m.after.onHand} · Резерв: {m.before.reserved} →{' '}
                  {m.after.reserved} · Свободно: {m.before.available} →{' '}
                  {m.after.available}
                </p>
                <p>
                  <time dateTime={m.at}>{displayDate(m.at)}</time>
                </p>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}
