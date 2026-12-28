import type { HistoryEntry, Snapshot, Item } from '../api';
import { stageLabels } from '../types';
import { moneyText } from '../order-format';
const date = (at: string) =>
  new Date(at).toLocaleString('ru-RU', {
    dateStyle: 'short',
    timeStyle: 'medium',
  });
function itemText(i: Item) {
  return (
    i.clientName +
    ' — ' +
    i.quantity +
    ' ' +
    i.unit +
    (i.status === 'matched'
      ? ' · ' +
        i.supplierName +
        ' (' +
        i.supplierSku +
        ') · ' +
        moneyText(i.unitPriceKopecks!) +
        ' за ед. · ' +
        moneyText(i.lineTotalKopecks!) +
        (i.shippingEta ? ' · ' + i.shippingEta : '')
      : ' · В подборе')
  );
}
function describe(event: HistoryEntry): { title: string; lines: string[] } {
  switch (event.type) {
    case 'created':
      return {
        title: 'Заявка открыта',
        lines: [
          stageLabels[event.stage] + ' · Позиций: ' + event.details.count,
        ],
      };
    case 'item_added':
      return {
        title: 'Добавлена позиция',
        lines: [itemText(event.details.after)],
      };
    case 'item_updated':
      return {
        title: 'Изменена позиция',
        lines: [
          'Было: ' + itemText(event.details.before),
          'Стало: ' + itemText(event.details.after),
        ],
      };
    case 'item_removed':
      return {
        title: 'Удалена позиция',
        lines: [itemText(event.details.before)],
      };
    case 'invoice_issued':
      return {
        title: 'Счёт выставлен',
        lines: [
          event.details.number +
            ' · ' +
            moneyText(event.details.totalKopecks) +
            ' · Позиций: ' +
            event.details.matched,
        ],
      };
    case 'invoice_cancelled':
      return {
        title: 'Счёт отозван',
        lines: [event.details.number + ' · ' + stageLabels[event.stage]],
      };
    case 'stage_changed':
      return {
        title: stageLabels[event.stage],
        lines:
          'importedOfferItemIds' in event.details
            ? [
                'Подобрано исходных позиций: ' +
                  event.details.importedOfferItemIds.length,
              ]
            : [
                'Позиций счёта: ' +
                  event.details.matched +
                  ' · ' +
                  moneyText(event.details.totalKopecks),
              ],
      };
  }
}
export default function EventHistory({ snapshot }: { snapshot: Snapshot }) {
  return (
    <section
      className="cabinet-panel cabinet-history"
      aria-label="История заявки"
    >
      <details>
        <summary>История заявки · {snapshot.history.length}</summary>
        <ol className="cabinet-history-list" role="list">
          {snapshot.history.map((event) => {
            const entry = describe(event);
            return (
              <li key={event.revision}>
                <strong>{entry.title}</strong>
                <p>
                  <time dateTime={event.at}>{date(event.at)}</time>
                </p>
                {entry.lines.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </li>
            );
          })}
        </ol>
        {snapshot.documents.length > 0 && (
          <>
            <h3 className="cabinet-description">Документы</h3>
            <ul className="cabinet-history-list" role="list">
              {snapshot.documents.map((d) => (
                <li key={d.documentId}>
                  <strong>{d.number}</strong>
                  <p>
                    {moneyText(d.totalKopecks)} · Позиций: {d.matched}
                  </p>
                  <p>
                    Выставлен:{' '}
                    <time dateTime={d.issuedAt}>{date(d.issuedAt)}</time>
                  </p>
                  <p>
                    {d.cancelledAt ? (
                      <>
                        Отозван:{' '}
                        <time dateTime={d.cancelledAt}>
                          {date(d.cancelledAt)}
                        </time>
                      </>
                    ) : (
                      'Действующий счёт'
                    )}
                  </p>
                </li>
              ))}
            </ul>
          </>
        )}
      </details>
    </section>
  );
}
