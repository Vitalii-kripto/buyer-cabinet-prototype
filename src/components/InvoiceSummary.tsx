import type { MouseEvent } from 'react';
import { Download, FileText, Warehouse } from 'lucide-react';
import type {
  Document,
  Snapshot,
  SelectedDocument,
  LegacyDocument,
  FulfillmentPart,
} from '../api';
import { assignedWarehouse, documentParts } from '../types';
import { moneyText } from '../order-format';
import { documentTerms, offerEta, maxDocumentLead } from '../delivery-terms';
import {
  batchLabels,
  displayDate,
  plannedDateText,
  warehouseName,
  costCopy,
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
export function jumpInvoice(
  event: MouseEvent<HTMLAnchorElement>,
  documentId: string,
) {
  event.preventDefault();
  const target = document.getElementById('invoice-' + documentId);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start' });
}
function PartTimeline({ part }: { part: FulfillmentPart }) {
  const index = steps.indexOf(part.stage as (typeof steps)[number]);
  return (
    <ol
      className="cabinet-batch-steps cabinet-batch-steps-visible"
      aria-label="Этапы партии"
    >
      {steps.slice(2).map((stage, i) => {
        const complete = i + 2 < index || part.stage === 'shipped';
        return (
          <li
            key={stage}
            aria-current={
              !complete && stage === part.stage ? 'step' : undefined
            }
          >
            <span>{labels[i + 2]}</span>
            <strong>
              {complete
                ? 'Пройден'
                : stage === part.stage
                  ? 'Текущий'
                  : 'Предстоит'}
            </strong>
          </li>
        );
      })}
    </ol>
  );
}
function SelectedInvoice({
  d,
  s,
  disabled,
  busy,
  onDownload,
}: {
  d: SelectedDocument;
  s: Snapshot;
  disabled: boolean;
  busy: string | null;
  onDownload: (d: Document) => void;
}) {
  return (
    <article
      className="cabinet-batch cabinet-combined-invoice"
      id={'invoice-' + d.documentId}
      tabIndex={-1}
      data-document-id={d.documentId}
    >
      <div className="cabinet-document-title">
        <FileText size={20} aria-hidden="true" />
        <div>
          <strong>{batchLabels[d.stage]}</strong>
          <p>Счёт {d.number}</p>
          <span>
            {moneyText(d.totalKopecks)} · Строк: {d.lines.length} · Складов:{' '}
            {d.parts.length}
          </span>
        </div>
      </div>
      <p className="cabinet-description">
        Выставлен: <time dateTime={d.issuedAt}>{displayDate(d.issuedAt)}</time>
      </p>
      {d.cancelledAt ? (
        <p className="cabinet-description">
          Отозван:{' '}
          <time dateTime={d.cancelledAt}>{displayDate(d.cancelledAt)}</time>.
          Скачивание недоступно.
        </p>
      ) : (
        <>
          <p className="cabinet-description">
            {d.paidAt ? (
              <>
                Оплата всего счёта отмечена:{' '}
                <time dateTime={d.paidAt}>{displayDate(d.paidAt)}</time>
              </>
            ) : (
              'Ожидается единая отметка оплаты всего счёта.'
            )}
          </p>
          {d.plannedDate && (
            <p className="cabinet-description">
              Плановый крайний срок последней партии:{' '}
              <time dateTime={d.plannedDate}>
                {plannedDateText(d.plannedDate)}
              </time>
            </p>
          )}
          <p className="cabinet-training-note">Не для оплаты</p>
          <button
            type="button"
            className="cabinet-download"
            disabled={disabled || busy !== null}
            onClick={() => onDownload(d)}
            aria-label={'Скачать счёт (PDF), ' + d.number}
          >
            <Download size={18} aria-hidden="true" />
            {busy === d.documentId ? 'Скачиваем счёт…' : 'Скачать счёт (PDF)'}
          </button>
        </>
      )}
      {d.parts.map((part) => {
        const lines = d.lines.filter((l) => l.warehouseId === part.warehouseId);
        return (
          <section
            key={part.warehouseId}
            className="cabinet-combined-part"
            data-part-warehouse={part.warehouseId}
            aria-label={warehouseName(s, part.warehouseId)}
          >
            <h4>{warehouseName(s, part.warehouseId)}</h4>
            <strong>{batchLabels[part.stage]}</strong>
            <p>
              {moneyText(part.totalKopecks)} · Строк: {lines.length}
            </p>
            <p className="cabinet-description">
              Сроки по товарам:{' '}
              {[...new Set(lines.map((l) => l.shippingEta))].join('; ')}.
            </p>
            {part.plannedDate && (
              <p className="cabinet-description">
                Плановый крайний срок отгрузки партии:{' '}
                <time dateTime={part.plannedDate}>
                  {plannedDateText(part.plannedDate)}
                </time>
              </p>
            )}
            {part.preparingAt && (
              <p className="cabinet-description">
                Подготовка начата:{' '}
                <time dateTime={part.preparingAt}>
                  {displayDate(part.preparingAt)}
                </time>
              </p>
            )}
            {part.shippedAt && (
              <p className="cabinet-description">
                Отгрузка отмечена:{' '}
                <time dateTime={part.shippedAt}>
                  {displayDate(part.shippedAt)}
                </time>
              </p>
            )}
            {part.stage !== 'cancelled' && <PartTimeline part={part} />}
            <details className="cabinet-batch-details">
              <summary>Товары и сроки партии</summary>
              <ul className="cabinet-batch-lines">
                {lines.map((l) => (
                  <li key={l.id}>
                    {l.clientName} · {l.quantity} {l.unit} ·{' '}
                    {moneyText(l.lineTotalKopecks)} · {l.shippingEta}
                  </li>
                ))}
              </ul>
            </details>
          </section>
        );
      })}
    </article>
  );
}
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
  const cost = costCopy(s);
  return (
    <section
      className="cabinet-panel cabinet-invoice"
      aria-labelledby="invoice-heading"
    >
      <h2 id="invoice-heading" className="cabinet-eyebrow">
        {cost.label}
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
      <p
        className={
          cost.label === 'Предварительная стоимость'
            ? 'cabinet-pending'
            : 'cabinet-description'
        }
      >
        {cost.note}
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
      {s.documents.some((d) => d.warehouseId === null) && (
        <section
          className="cabinet-selected-invoices"
          aria-label="Объединённые счета"
        >
          <h3>Объединённые счета</h3>
          {s.documents
            .filter((d): d is SelectedDocument => d.warehouseId === null)
            .map((d) => (
              <SelectedInvoice
                key={d.documentId}
                d={d}
                s={s}
                disabled={disabled}
                busy={busy}
                onDownload={onDownload}
              />
            ))}
        </section>
      )}
      <div className="cabinet-batches">
        <h3>Партии по складам</h3>
        {s.warehouses.map((w) => {
          const docs = s.documents.filter(
              (d): d is LegacyDocument => d.warehouseId === w.id,
            ),
            draft = s.view.items.filter((i) =>
              i.allocations.some((a) => a.warehouseId === w.id && a.draft > 0),
            ),
            quantity = draft.reduce(
              (n, i) =>
                n + i.allocations.find((a) => a.warehouseId === w.id)!.draft,
              0,
            );
          const activeDocs = s.documents
            .flatMap(documentParts)
            .filter((p) => p.warehouseId === w.id && p.stage !== 'cancelled');
          const selectedDocs = s.documents.filter(
            (d): d is SelectedDocument =>
              d.warehouseId === null &&
              d.parts.some((p) => p.warehouseId === w.id),
          );
          const groupItems =
            s.warehouses.length === 3
              ? s.view.items.filter((i) => assignedWarehouse(i.id) === w.id)
              : [];
          const groupPending = groupItems.filter(
            (i) => !i.excluded && i.unselectedQuantity > 0,
          );
          const groupAmount =
            draft.reduce(
              (sum, i) =>
                sum +
                (i.allocations.find((a) => a.warehouseId === w.id)?.draft ??
                  0) *
                  (i.unitPriceKopecks ?? 0),
              0,
            ) + activeDocs.reduce((sum, d) => sum + d.totalKopecks, 0);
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
                {quantity > 0 || activeDocs.length > 0
                  ? moneyText(groupAmount)
                  : 'Ещё не рассчитана'}
              </p>
              {groupItems.length > 0 && (
                <p className="cabinet-description">
                  Позиций в группе: {groupItems.length}
                  {groupPending.length > 0
                    ? ' · Ожидают подбора: ' + groupPending.length
                    : ''}
                </p>
              )}
              {w.id === 'long' && groupPending.length > 0 && (
                <p className="cabinet-description">
                  Возможная отгрузка: {offerEta(10)} (учебный срок). Стоимость
                  неподобранного количества неизвестна.
                </p>
              )}
              {draft.length > 0 && (
                <p className="cabinet-description">
                  Сроки подобранных товаров (до счёта):{' '}
                  {[...new Set(draft.map((i) => offerEta(i.id)))].join('; ')}.
                </p>
              )}
              {quantity > 0 && (
                <p className="cabinet-description">
                  Подобрано для нового счёта: {draft.length} поз., {quantity}{' '}
                  ед.
                </p>
              )}
              {docs.length === 0 && selectedDocs.length === 0 && (
                <p className="cabinet-description">
                  {quantity
                    ? 'Счёт ещё не выставлен.'
                    : 'Партия пока не сформирована.'}
                </p>
              )}
              {selectedDocs.map((d) => {
                const part = d.parts.find((p) => p.warehouseId === w.id)!;
                return (
                  <p key={d.documentId} className="cabinet-description">
                    <a
                      href={'#invoice-' + d.documentId}
                      onClick={(e) => jumpInvoice(e, d.documentId)}
                    >
                      Счёт {d.number}
                    </a>{' '}
                    · {batchLabels[part.stage]} · {moneyText(part.totalKopecks)}
                  </p>
                );
              })}
              {docs.map((d) => (
                <article
                  className="cabinet-batch"
                  key={d.documentId}
                  data-document-id={d.documentId}
                  id={'invoice-' + d.documentId}
                  tabIndex={-1}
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
                    Сроки по товарам: {documentTerms(d).join('; ')}. Крайний
                    срок — до {maxDocumentLead(d)} раб. дн. после оплаты.
                  </p>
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
                      Плановый крайний срок отгрузки партии:{' '}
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
                      <ol
                        className="cabinet-batch-steps cabinet-batch-steps-visible"
                        aria-label="Этапы партии"
                      >
                        {steps.slice(2).map((stage, i) => {
                          const index = steps.indexOf(
                            d.stage as (typeof steps)[number],
                          );
                          const complete =
                            i + 2 < index || d.stage === 'shipped';
                          return (
                            <li
                              key={stage}
                              aria-current={
                                !complete && stage === d.stage
                                  ? 'step'
                                  : undefined
                              }
                            >
                              <span>{labels[i + 2]}</span>
                              <strong>
                                {complete
                                  ? 'Пройден'
                                  : stage === d.stage
                                    ? 'Текущий'
                                    : 'Предстоит'}
                              </strong>
                            </li>
                          );
                        })}
                      </ol>
                      <details className="cabinet-batch-details">
                        <summary>Товары и сроки партии</summary>
                        <ul className="cabinet-batch-lines">
                          {d.lines.map((l) => (
                            <li key={l.id}>
                              {l.clientName} · {l.quantity} {l.unit} ·{' '}
                              {moneyText(l.lineTotalKopecks)} · {l.shippingEta}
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
