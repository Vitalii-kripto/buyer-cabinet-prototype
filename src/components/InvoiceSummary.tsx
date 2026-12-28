import { Download, FileText, Warehouse } from 'lucide-react';
import type { Document, Snapshot } from '../api';
import { moneyText } from '../order-format';
import {
  batchLabels,
  displayDate,
  plannedDateText,
  warehouseName,
} from '../presentation';
const steps = [
  'received',
  'matching',
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
const labels = [
  'Заявка получена',
  'Подбираем товары',
  'Счёт выставлен',
  'Оплата получена',
  'Готовим к отгрузке',
  'Товары отгружены',
];
export default function InvoiceSummary({
  snapshot: s,
  disabled,
  busy,
  error,
  onDownload,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  busy: string | null;
  error: string | null;
  onDownload: (d: Document) => void;
}) {
  const v = s.view;
  return (
    <section
      className="cabinet-panel cabinet-invoice"
      aria-labelledby="invoice-heading"
    >
      <h2 id="invoice-heading" className="cabinet-eyebrow">
        Сумма выбранных товаров
      </h2>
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
      <dl className="cabinet-payment cabinet-amounts">
        {(['reserved', 'invoiced', 'paid', 'shipped'] as const).map((k, i) => (
          <div key={k}>
            <dt>
              {['В резерве', 'Выставлено счетов', 'Оплачено', 'Отгружено'][i]}
            </dt>
            <dd>{moneyText(v[`${k}Kopecks`])}</dd>
          </div>
        ))}
      </dl>
      <p className="cabinet-description">
        Количество и суммы указаны по фактическим выбранным товарам. Резерв
        включает товары до отгрузки.
      </p>
      <div className="cabinet-batches">
        <h3>Партии по складам</h3>
        {s.warehouses.map((w) => {
          const docs = s.documents.filter((d) => d.warehouseId === w.id),
            draft = s.view.items.filter((i) =>
              i.allocations.some((a) => a.warehouseId === w.id && a.draft > 0),
            ),
            quantity = draft.reduce(
              (n, i) =>
                n + i.allocations.find((a) => a.warehouseId === w.id)!.draft,
              0,
            );
          return (
            <section
              key={w.id}
              className="cabinet-warehouse"
              data-warehouse-summary={w.id}
              aria-label={w.name}
            >
              <h4 className="cabinet-warehouse-heading">
                <Warehouse size={22} aria-hidden="true" />
                {w.name}
              </h4>
              <p className="cabinet-warehouse-amount">
                {moneyText(
                  s.view.items.reduce(
                    (sum, item) =>
                      sum +
                      (item.allocations.find(
                        (allocation) => allocation.warehouseId === w.id,
                      )?.draft ?? 0) *
                        (s.catalogue.find((product) => product.id === item.id)
                          ?.unitPriceKopecks ?? 0),
                    0,
                  ) +
                    docs
                      .filter((document) => document.stage !== 'cancelled')
                      .reduce(
                        (sum, document) => sum + document.totalKopecks,
                        0,
                      ),
                )}
              </p>
              <p className="cabinet-description">
                Срок: {w.leadBusinessDays} раб. дн. после оплаты
              </p>
              {quantity > 0 && (
                <p className="cabinet-description">
                  Подобрано для нового счёта: {draft.length} поз.
                </p>
              )}
              {docs.length === 0 && (
                <p className="cabinet-description">
                  {quantity
                    ? 'Счёт ещё не выставлен.'
                    : 'Партия пока не сформирована.'}
                </p>
              )}
              {docs.map((d) => (
                <article
                  className="cabinet-batch"
                  key={d.documentId}
                  data-document-id={d.documentId}
                >
                  <div className="cabinet-document-title">
                    <FileText size={20} aria-hidden="true" />
                    <div>
                      <strong>{batchLabels[d.stage]}</strong>
                      <p>Счёт {d.number}</p>
                      <span>
                        {moneyText(d.totalKopecks)} · Позиций: {d.lines.length}
                      </span>
                    </div>
                  </div>
                  <p className="cabinet-description">
                    Выставлен:{' '}
                    <time dateTime={d.issuedAt}>{displayDate(d.issuedAt)}</time>
                  </p>
                  {d.paidAt && (
                    <p className="cabinet-description">
                      Оплата отмечена:{' '}
                      <time dateTime={d.paidAt}>{displayDate(d.paidAt)}</time>
                    </p>
                  )}
                  {d.plannedDate && (
                    <p className="cabinet-description">
                      Плановая дата отгрузки:{' '}
                      <time dateTime={d.plannedDate}>
                        {plannedDateText(d.plannedDate)}
                      </time>
                    </p>
                  )}
                  {d.preparingAt && (
                    <p className="cabinet-description">
                      Подготовка начата:{' '}
                      <time dateTime={d.preparingAt}>
                        {displayDate(d.preparingAt)}
                      </time>
                    </p>
                  )}
                  {d.shippedAt && (
                    <p className="cabinet-description">
                      Отгрузка отмечена:{' '}
                      <time dateTime={d.shippedAt}>
                        {displayDate(d.shippedAt)}
                      </time>
                    </p>
                  )}
                  {d.cancelledAt ? (
                    <p className="cabinet-description">
                      Отозван:{' '}
                      <time dateTime={d.cancelledAt}>
                        {displayDate(d.cancelledAt)}
                      </time>
                      . Скачивание недоступно.
                    </p>
                  ) : (
                    <>
                      <details className="cabinet-batch-details">
                        <summary>Этапы и товары партии</summary>
                        <ol
                          className="cabinet-batch-steps"
                          aria-label="Этапы партии"
                        >
                          {steps.map((stage, i) => (
                            <li
                              key={stage}
                              aria-current={
                                stage === d.stage ? 'step' : undefined
                              }
                            >
                              {labels[i]} —{' '}
                              {i <
                              steps.indexOf(d.stage as (typeof steps)[number])
                                ? 'Пройден'
                                : stage === d.stage
                                  ? 'Текущий'
                                  : 'Предстоит'}
                            </li>
                          ))}
                        </ol>
                        <ul className="cabinet-batch-lines">
                          {d.lines.map((l) => (
                            <li key={l.id}>
                              {l.clientName} · {l.quantity} {l.unit} ·{' '}
                              {moneyText(l.lineTotalKopecks)}
                            </li>
                          ))}
                        </ul>
                      </details>
                      <p className="cabinet-training-note">Не для оплаты</p>
                      <button
                        type="button"
                        className="cabinet-download"
                        disabled={disabled || busy !== null}
                        onClick={() => onDownload(d)}
                        aria-label={
                          'Скачать счёт (PDF), ' +
                          warehouseName(s, d.warehouseId) +
                          ', ' +
                          d.number
                        }
                      >
                        <Download size={18} aria-hidden="true" />
                        {busy === d.documentId
                          ? 'Скачиваем счёт…'
                          : 'Скачать счёт (PDF)'}
                      </button>
                    </>
                  )}
                </article>
              ))}
            </section>
          );
        })}
        {error && (
          <p className="cabinet-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
