import { jumpInvoice } from './InvoiceSummary';
import type { Snapshot } from '../api';
import { documentParts } from '../types';
import {
  buyerNextStep,
  pendingSelection,
  costCopy,
  invoiceReference,
} from '../presentation';
import { moneyText } from '../order-format';

export default function StatusOverview({
  snapshot: s,
}: {
  snapshot: Snapshot;
}) {
  const v = s.view,
    pending = pendingSelection(s).length,
    cost = costCopy(s);
  const docs = s.documents.filter((d) => d.stage !== 'cancelled');
  const awaiting = docs.filter((d) => d.stage === 'invoiced');
  const parts = docs.flatMap(documentParts);
  const draft = v.items.some((i) => i.allocations.some((a) => a.draft > 0));
  const steps = [
    { label: 'Заявка', state: 'Пройден' },
    {
      label: 'Подбор',
      state: pending
        ? s.stage === 'received'
          ? 'Предстоит'
          : 'В работе'
        : 'Пройден',
    },
    {
      label: 'Счета',
      state:
        v.complete && !docs.length
          ? 'Не требуется'
          : !docs.length
            ? 'Предстоит'
            : draft || pending
              ? 'В работе'
              : 'Пройден',
    },
    {
      label: 'Отгрузка',
      state: v.complete
        ? 'Завершено'
        : parts.some(
              (p) =>
                p.stage === 'paid' ||
                p.stage === 'preparing' ||
                p.stage === 'shipped',
            )
          ? 'В работе'
          : 'Предстоит',
    },
  ];
  const next = awaiting.length
    ? 'Скачайте учебн' +
      (awaiting.length === 1 ? 'ый счёт.' : 'ые счета.') +
      ' Реальная оплата не требуется.' +
      (draft ? ' На оставшиеся подобранные товары ожидается счёт.' : '') +
      (pending ? ' Остальные товары ещё подбираются.' : '')
    : buyerNextStep(s);
  return (
    <section
      className="cabinet-panel cabinet-status buyer-compact-status"
      aria-labelledby="processing-heading"
    >
      <div className="buyer-status-top">
        <div>
          <p className="cabinet-eyebrow">Состояние заявки</p>
          <h2 id="processing-heading">{v.statusLabel}</h2>
        </div>
        <div className="cabinet-progress-block">
          <p className="cabinet-progress-label">
            Отгружено полностью: {v.fulfilledPositions} из {v.count} позиций
          </p>
          <progress
            className="cabinet-progress"
            value={v.fulfilledPositions}
            max={v.count}
            aria-label="Полностью отгруженные позиции"
          />
        </div>
      </div>
      <div className="buyer-financial-grid">
        <div>
          <h3 id="invoice-heading" className="cabinet-eyebrow">
            {cost.label}
          </h3>
          <p
            className={
              'cabinet-total' +
              (v.totalKopecks === null ? ' cabinet-total--unknown' : '')
            }
          >
            {v.totalKopecks === null
              ? 'Ещё не рассчитана'
              : moneyText(v.totalKopecks)}
          </p>
        </div>
        <div>
          <p className="cabinet-eyebrow">Выставлено счетов</p>
          <strong>{moneyText(v.invoicedKopecks)}</strong>
        </div>
        <div>
          <p className="cabinet-eyebrow">Оплачено</p>
          <strong>{moneyText(v.paidKopecks)}</strong>
        </div>
      </div>
      <p className={pending ? 'cabinet-pending' : 'cabinet-description'}>
        {cost.note}
        {!pending && draft && v.totalKopecks !== null
          ? ' На товары стоимостью ' +
            moneyText(v.totalKopecks - v.invoicedKopecks) +
            ' счёт ещё не выставлен.'
          : ''}
      </p>
      <dl className="cabinet-next buyer-compact-counts">
        <div>
          <dt>Подобрано</dt>
          <dd>
            {v.matched} из {v.count} позиций
          </dd>
        </div>
        {pending > 0 && (
          <div>
            <dt>Ожидают подбора</dt>
            <dd>{pending} поз.</dd>
          </div>
        )}
        {v.excluded > 0 && (
          <div>
            <dt>Исключено</dt>
            <dd>{v.excluded} поз.</dd>
          </div>
        )}
      </dl>
      <ol
        className="cabinet-order-steps buyer-compact-steps"
        aria-label="Этапы обработки заявки"
      >
        {steps.map((step) => (
          <li key={step.label} data-state={step.state}>
            <span>{step.label}</span>
            <strong>{step.state}</strong>
          </li>
        ))}
      </ol>
      <div className="cabinet-buyer-next">
        <h3>Следующий шаг</h3>
        <p>{next}</p>
        {awaiting.length > 0 && (
          <nav
            aria-label="Перейти к неоплаченным счетам"
            className="cabinet-invoice-links"
          >
            {awaiting.map((d) => (
              <a
                key={d.documentId}
                href={'#invoice-' + d.documentId}
                onClick={(e) => jumpInvoice(e, d.documentId)}
              >
                К счёту {invoiceReference(s, d)}
                <span className="sr-only"> {d.number}</span>
              </a>
            ))}
          </nav>
        )}
      </div>
    </section>
  );
}
