import type { MouseEvent } from 'react';
import { Download, FileText, Truck } from 'lucide-react';
import type { Document, Snapshot } from '../api';
import { assignedWarehouse, documentParts } from '../types';
import { moneyText } from '../order-format';
import { offerEta } from '../delivery-terms';
import {
  batchLabels,
  displayDate,
  plannedDateText,
  invoiceReference,
} from '../presentation';

export function jumpInvoice(
  event: MouseEvent<HTMLAnchorElement>,
  documentId: string,
) {
  event.preventDefault();
  const target = document.getElementById('invoice-' + documentId);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: 'start' });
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
  const active = s.documents
    .filter((d) => d.stage !== 'cancelled')
    .sort((a, b) => a.revision - b.revision);
  const cancelled = s.documents
    .filter((d) => d.stage === 'cancelled')
    .sort((a, b) => a.revision - b.revision);
  return (
    <section
      className="cabinet-panel cabinet-invoice buyer-documents-shipments"
      aria-label="Счета и отгрузки"
    >
      <section className="cabinet-current-invoices" aria-label="Счета">
        <h2>Счета</h2>
        {!active.length && (
          <p className="cabinet-description">Счёт пока не выставлен.</p>
        )}
        {active.length > 0 && (
          <p className="cabinet-training-note">
            Учебные счета. Реальная оплата не требуется.
          </p>
        )}
        {active.map((d) => (
          <article
            key={d.documentId}
            id={'invoice-' + d.documentId}
            tabIndex={-1}
            data-document-id={d.documentId}
            className="cabinet-batch buyer-invoice-row"
          >
            <div className="buyer-invoice-main">
              <div className="cabinet-document-title">
                <FileText size={20} aria-hidden="true" />
                <div>
                  <strong>
                    {documentParts(d).length > 1 ? 'Объединённый счёт' : 'Счёт'}{' '}
                    {invoiceReference(s, d)}
                  </strong>
                  <p>
                    {d.lines.length} поз. ·{' '}
                    {d.paidAt ? 'Оплачен' : 'Ожидает отметки оплаты'}
                  </p>
                </div>
              </div>
              <strong className="buyer-invoice-amount">
                {moneyText(d.totalKopecks)}
              </strong>
              <button
                type="button"
                className="cabinet-download"
                disabled={disabled || busy !== null}
                onClick={() => onDownload(d)}
                aria-label={'Скачать счёт (PDF), ' + d.number}
              >
                <Download size={18} aria-hidden="true" />
                {busy === d.documentId
                  ? 'Скачиваем счёт…'
                  : 'Скачать счёт (PDF)'}
              </button>
            </div>
            <details className="cabinet-official-number buyer-extra">
              <summary>Подробности счёта</summary>
              <p>{d.number}</p>
              <p>
                Выставлен: {displayDate(d.issuedAt)}
                {d.paidAt ? ' · Оплата отмечена: ' + displayDate(d.paidAt) : ''}
              </p>
              <p>Не для оплаты.</p>
            </details>
          </article>
        ))}
        {error && (
          <p className="cabinet-error" role="alert">
            {error}
          </p>
        )}
      </section>
      <section
        className="cabinet-warehouse-overview buyer-shipments"
        aria-label="Отгрузки"
      >
        <h2>Отгрузки</h2>
        {s.warehouses.map((w) => {
          const parts = active.flatMap((d) =>
            documentParts(d)
              .filter((p) => p.warehouseId === w.id)
              .map((p) => ({
                d,
                p,
                lines: d.lines.filter((l) => l.warehouseId === w.id),
              })),
          );
          const drafts = s.view.items.filter((i) =>
            i.allocations.some((a) => a.warehouseId === w.id && a.draft > 0),
          );
          const pending = s.view.items.filter(
            (i) =>
              !i.excluded &&
              i.unselectedQuantity > 0 &&
              (s.warehouses.length === 3
                ? assignedWarehouse(i.id) === w.id
                : i.allocations.some(
                    (a) => a.warehouseId === w.id && a.available > 0,
                  )),
          );
          const draftTerms = [...new Set(drafts.map((i) => offerEta(i.id)))];
          return (
            <section
              key={w.id}
              data-warehouse-summary={w.id}
              className="buyer-shipment-group"
              aria-label={w.name}
            >
              <h3>
                <Truck size={19} aria-hidden="true" />
                {w.name}
              </h3>
              <div className="buyer-shipment-rows">
                {parts.map(({ d, p, lines }) => (
                  <div
                    key={d.documentId}
                    className="buyer-shipment-row"
                    data-shipment-document={d.documentId}
                  >
                    <div>
                      <strong>
                        {p.stage === 'invoiced'
                          ? 'Ожидает оплаты'
                          : batchLabels[p.stage]}
                      </strong>
                      <p className="cabinet-description">
                        {lines.length} поз.
                        {parts.length > 1
                          ? ' · Счёт ' + invoiceReference(s, d)
                          : ''}
                      </p>
                    </div>
                    <div className="buyer-shipment-date">
                      {p.shippedAt ? (
                        <p>
                          Отгружено:{' '}
                          <time dateTime={p.shippedAt}>
                            {displayDate(p.shippedAt)}
                          </time>
                        </p>
                      ) : p.plannedDate ? (
                        <p>
                          Отгрузка до{' '}
                          <time dateTime={p.plannedDate}>
                            {plannedDateText(p.plannedDate)}
                          </time>
                        </p>
                      ) : (
                        <p>
                          {[...new Set(lines.map((l) => l.shippingEta))].join(
                            '; ',
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
                {drafts.length > 0 && (
                  <div className="buyer-shipment-row">
                    <div>
                      <strong>Ожидает счёта</strong>
                      <p className="cabinet-description">
                        {drafts.length} поз.
                      </p>
                    </div>
                    <p className="buyer-shipment-date">
                      {draftTerms.join('; ')}
                    </p>
                  </div>
                )}
                {pending.length > 0 && (
                  <div className="buyer-shipment-row">
                    <div>
                      <strong>
                        {s.warehouses.length === 3
                          ? 'Ожидает подбора'
                          : 'Возможный склад для подбора'}
                      </strong>
                      <p className="cabinet-description">
                        {pending.length} поз. · стоимость уточняется
                      </p>
                    </div>
                    <p className="buyer-shipment-date">
                      {pending.some((i) => i.id === 10)
                        ? 'Возможная отгрузка: ' +
                          offerEta(10) +
                          ' (учебный срок).'
                        : 'Срок уточняется'}
                    </p>
                  </div>
                )}
                {!parts.length && !drafts.length && !pending.length && (
                  <p className="cabinet-description">
                    Партия пока не сформирована.
                  </p>
                )}
              </div>
            </section>
          );
        })}
      </section>
      {cancelled.length > 0 && (
        <details className="cabinet-cancelled-invoices">
          <summary>История отозванных счетов ({cancelled.length})</summary>
          {cancelled.map((d) => (
            <article
              key={d.documentId}
              className="cabinet-batch"
              data-document-id={d.documentId}
            >
              <strong>Счёт {invoiceReference(s, d)} · Отозван</strong>
              <p>
                {moneyText(d.totalKopecks)} · {displayDate(d.cancelledAt!)}
              </p>
              <details className="cabinet-official-number">
                <summary>Номер документа в PDF</summary>
                <p>{d.number}</p>
              </details>
            </article>
          ))}
        </details>
      )}
    </section>
  );
}
