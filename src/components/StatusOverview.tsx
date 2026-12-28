import { jumpInvoice } from './InvoiceSummary';
import type { Snapshot } from '../api';
import {
  displayDate,
  statusCopy,
  buyerNextStep,
  pendingSelection,
  orderSteps,
} from '../presentation';
export default function StatusOverview({
  snapshot: s,
}: {
  snapshot: Snapshot;
}) {
  const v = s.view;
  return (
    <section
      className="cabinet-panel cabinet-status"
      aria-labelledby="processing-heading"
    >
      <p className="cabinet-eyebrow">Состояние заявки</p>
      <h2 id="processing-heading">{v.statusLabel}</h2>
      <p className="cabinet-description">{statusCopy(s)}</p>
      <div className="cabinet-buyer-next">
        <h3>Следующий шаг</h3>
        <p>{buyerNextStep(s)}</p>
        {s.documents.some((d) => d.stage === 'invoiced') && (
          <nav
            aria-label="Перейти к неоплаченным счетам"
            className="cabinet-invoice-links"
          >
            {s.documents
              .filter((d) => d.stage === 'invoiced')
              .map((d, i) => (
                <a
                  key={d.documentId}
                  href={'#invoice-' + d.documentId}
                  onClick={(e) => jumpInvoice(e, d.documentId)}
                >
                  К счёту {i + 1}
                  <span className="sr-only"> {d.number}</span>
                </a>
              ))}
          </nav>
        )}
      </div>
      <ol className="cabinet-order-steps" aria-label="Этапы обработки заявки">
        {orderSteps(s).map((step) => (
          <li key={step.label}>
            <span>{step.label}</span>
            <strong>{step.state}</strong>
          </li>
        ))}
      </ol>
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
      <dl className="cabinet-next">
        <div>
          <dt>Подобрано</dt>
          <dd>
            {v.matched} из {v.count} позиций
          </dd>
        </div>
        <div>
          <dt>Ожидают подбора</dt>
          <dd>
            {pendingSelection(s).length} поз. с неподобранным количеством
            {v.excluded > 0 && <>; {v.excluded} полностью исключено</>}
          </dd>
        </div>
      </dl>
      {s.history.at(-1) && (
        <p className="cabinet-last-change">
          Последнее изменение:{' '}
          <time dateTime={s.history.at(-1)!.at}>
            {displayDate(s.history.at(-1)!.at)}
          </time>
        </p>
      )}
    </section>
  );
}
