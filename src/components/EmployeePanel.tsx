import { useRef, useState, useEffect } from 'react';
import { Download } from 'lucide-react';
import type {
  Snapshot,
  Item,
  WarehouseId,
  SelectionInput,
  BatchAction,
  Document,
} from '../api';
import { moneyText } from '../order-format';
import { invoiceReference, costCopy } from '../presentation';
import { documentParts } from '../types';
import { offerEta } from '../delivery-terms';
import Positions from './EmployeeCompactPositions';
import ItemEditor from './ItemEditor';
import InvoiceEditor, { captureInvoiceDraft } from './InvoiceEditor';
import type { InvoiceDraft } from './InvoiceEditor';
import { invoiceRows, occupiedWarehouse } from './invoice-selection';
import type { InvoiceKey } from './invoice-selection';
import type { EditDraft } from './ItemEditor';
import './employee.css';
type Props = {
  snapshot: Snapshot;
  busy: boolean;
  error: string | null;
  onStart: () => void;
  onRefresh: () => void;
  onReset: () => void;
  onSelect: (
    productId: number,
    input: SelectionInput,
    expectedRevision: number,
  ) => Promise<boolean>;
  onIssue: (warehouseId: WarehouseId) => void;
  onIssueSelected: (
    items: InvoiceKey[],
    expectedRevision: number,
  ) => Promise<boolean>;
  onBatchAction: (
    documentId: string,
    action: BatchAction,
    warehouseId?: WarehouseId,
  ) => void;
  downloadBusy: string | null;
  downloadError: string | null;
  downloadDisabled: boolean;
  onDownload: (d: Document) => void;
};
const batchLabels = {
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
  cancelled: 'Счёт отозван',
  partially_shipped: 'Частично отгружено',
} as const;
const actions: Partial<
  Record<Document['stage'], { action: BatchAction; label: string }>
> = {
  invoiced: { action: 'pay', label: 'Подтвердить оплату' },
  paid: { action: 'prepare', label: 'Начать подготовку к отгрузке' },
  preparing: { action: 'ship', label: 'Подтвердить отгрузку' },
};
const stepStages = ['invoiced', 'paid', 'preparing', 'shipped'] as const;
const localDate = (date: string) =>
  new Date(date).toLocaleString('ru-RU', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
function BatchTimeline({ doc }: { doc: Pick<Document, 'stage'> }) {
  if (doc.stage === 'cancelled')
    return (
      <p className="employee-muted">
        Счёт отозван; зарезервированные по нему товары освобождены.
      </p>
    );
  const index = stepStages.findIndex((s) => s === doc.stage);
  return (
    <ol className="employee-batch-steps" role="list">
      {stepStages.map((stage, i) => (
        <li
          key={stage}
          aria-current={i === index ? 'step' : undefined}
          className={
            i === index ? 'employee-current' : i < index ? 'employee-done' : ''
          }
        >
          {batchLabels[stage]}{' '}
          <span>
            {i === index ? 'Текущий' : i < index ? 'Пройден' : 'Предстоит'}
          </span>
        </li>
      ))}
    </ol>
  );
}
export default function EmployeePanel({
  snapshot,
  busy,
  error,
  onStart,
  onRefresh,
  onReset,
  onSelect,
  onIssue,
  onIssueSelected,
  onBatchAction,
  downloadBusy,
  downloadError,
  downloadDisabled,
  onDownload,
}: Props) {
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const [invoiceDraft, setInvoiceDraft] = useState<InvoiceDraft | null>(null);
  const trigger = useRef<HTMLElement | null>(null),
    anchor = useRef<HTMLHeadingElement>(null);
  // Focus ownership tracks only a specific confirmed action, never a routine refresh.
  const pendingFocus = useRef<{
    sessionId: string;
    revision: number;
    warehouse?: WarehouseId;
    documentId?: string;
    expected: string;
  } | null>(null);
  const v = snapshot.view;
  const blocked = busy || error !== null || snapshot.endedAt !== null;
  const activeDraft = draft?.sessionId === snapshot.sessionId ? draft : null;
  const activeInvoiceDraft =
    invoiceDraft?.sessionId === snapshot.sessionId ? invoiceDraft : null;
  const canIssueSelected =
    snapshot.invoiceSelectionAvailable === true &&
    invoiceRows(snapshot).some((r) => r.reason === null);
  const currentDocs = snapshot.documents
    .filter((d) => d.stage !== 'cancelled')
    .sort((a, b) => a.revision - b.revision);
  const cancelledDocs = snapshot.documents.filter(
    (d) => d.stage === 'cancelled',
  );
  const cost = costCopy(snapshot);
  const pendingCount = v.items.filter(
    (i) => !i.excluded && i.unselectedQuantity > 0,
  ).length;
  const issueStores = snapshot.warehouses.flatMap((w) => {
    const drafts = v.items.flatMap((i) =>
      i.allocations
        .filter((a) => a.warehouseId === w.id && a.draft > 0)
        .map((a) => ({
          quantity: a.draft,
          price: i.unitPriceKopecks ?? 0,
          term: offerEta(i.id),
        })),
    );
    return drafts.length
      ? [
          {
            ...w,
            drafts,
            occupied: occupiedWarehouse(snapshot.documents, w.id),
          },
        ]
      : [];
  });
  useEffect(() => {
    const cancel = () => {
      pendingFocus.current = null;
    };
    const focus = (e: FocusEvent) => {
      if (
        e.target !== document.body &&
        e.target !== document.documentElement &&
        e.target !== trigger.current
      )
        cancel();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Tab') cancel();
    };
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', cancel, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);
  useEffect(() => {
    const intent = pendingFocus.current;
    if (!intent) return;
    if (error !== null || snapshot.sessionId !== intent.sessionId) {
      pendingFocus.current = null;
      return;
    }
    if (busy) return;
    pendingFocus.current = null;
    if (snapshot.revision !== intent.revision + 1) return;
    const active = document.activeElement;
    if (
      active !== document.body &&
      active !== document.documentElement &&
      active !== trigger.current
    )
      return;
    if (intent.expected === 'started' && snapshot.stage !== 'received') {
      anchor.current?.focus();
      return;
    }
    const doc = intent.documentId
      ? snapshot.documents.find((d) => d.documentId === intent.documentId)
      : snapshot.documents.find(
          (d) =>
            d.warehouseId === intent.warehouse &&
            d.revision === snapshot.revision,
        );
    if (!doc) return;
    const part =
      doc.warehouseId === null && intent.warehouse
        ? doc.parts.find((p) => p.warehouseId === intent.warehouse)
        : undefined;
    if ((part?.stage ?? doc.stage) !== intent.expected) return;
    if (doc.stage === 'cancelled') {
      anchor.current?.focus();
      return;
    }
    const section = document.getElementById(
      'employee-batch-' + doc.documentId + (part ? '-' + part.warehouseId : ''),
    );
    (
      section?.querySelector<HTMLElement>('[data-batch-next]') ??
      section?.querySelector<HTMLElement>('h3')
    )?.focus();
  }, [snapshot, busy, error]);
  function perform(
    element: HTMLButtonElement,
    expected: string,
    callback: () => void,
    warehouse?: WarehouseId,
    documentId?: string,
  ) {
    if (blocked) return;
    trigger.current = element;
    pendingFocus.current =
      document.activeElement === element
        ? {
            sessionId: snapshot.sessionId,
            revision: snapshot.revision,
            expected,
            warehouse,
            documentId,
          }
        : null;
    callback();
  }
  function open(item: Item) {
    if (blocked) return;
    const product = snapshot.catalogue.find((p) => p.id === item.id);
    if (!product) return;
    pendingFocus.current = null;
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setDraft({
      sessionId: snapshot.sessionId,
      revision: snapshot.revision,
      item,
      product,
      received: snapshot.stage === 'received',
    });
  }
  function openInvoice() {
    if (blocked || !canIssueSelected) return;
    pendingFocus.current = null;
    trigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setInvoiceDraft(captureInvoiceDraft(snapshot));
  }
  function close() {
    const previous = trigger.current;
    setDraft(null);
    setInvoiceDraft(null);
    requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement === document.documentElement
      ) {
        if (previous?.isConnected && !previous.matches(':disabled'))
          previous.focus();
        else anchor.current?.focus();
      }
    });
  }
  return (
    <div className="employee-panel" aria-busy={busy}>
      {error && (
        <div className="employee-error" role="alert">
          {error}
          <p>Показано последнее полученное состояние.</p>
        </div>
      )}
      <section
        className="employee-card employee-overview-compact"
        aria-labelledby="employee-stage-title"
      >
        <div className="employee-status-compact">
          <p className="employee-muted">Статус заявки</p>
          <h2 id="employee-stage-title">{v.statusLabel}</h2>
          <p>
            Полностью отгружено: {v.fulfilledPositions} из {v.count} позиций
          </p>
          <progress
            aria-label="Полностью отгруженные позиции"
            className="cabinet-progress"
            value={v.fulfilledPositions}
            max={v.count}
          />
          {pendingCount > 0 && (
            <p className="employee-muted">
              Ожидают подбора: {pendingCount} поз.
            </p>
          )}
          {v.complete && (
            <p className="employee-terminal">
              Обработка завершена · отгружено {v.shippedQuantity} ед.
            </p>
          )}
          {snapshot.stage === 'received' && (
            <button
              type="button"
              className="employee-button employee-primary"
              disabled={blocked}
              onClick={(e) => perform(e.currentTarget, 'started', onStart)}
            >
              Начать подбор
            </button>
          )}
        </div>
        <div className="employee-cost-compact">
          <p id="invoice-heading" className="employee-muted">
            {cost.label}
          </p>
          <p className="cabinet-total">
            {v.totalKopecks === null
              ? 'Ещё не рассчитана'
              : moneyText(v.totalKopecks)}
          </p>
          {pendingCount > 0 && <p className="employee-muted">{cost.note}</p>}
          <dl className="employee-summary employee-metrics">
            {(['reserved', 'invoiced', 'paid', 'shipped'] as const).map(
              (k, i) => (
                <div key={k}>
                  <dt>
                    {['В резерве', 'В счетах', 'Оплачено', 'Отгружено'][i]}
                  </dt>
                  <dd>
                    {v[`${k}Quantity`]} ед. · {moneyText(v[`${k}Kopecks`])}
                  </dd>
                </div>
              ),
            )}
          </dl>
        </div>
      </section>
      <div className="employee-actions">
        {error && (
          <button
            type="button"
            className="employee-button employee-secondary"
            disabled={busy}
            onClick={() => {
              pendingFocus.current = null;
              anchor.current?.focus();
              onRefresh();
            }}
          >
            Обновить данные
          </button>
        )}
        <button
          type="button"
          className="employee-button employee-secondary"
          disabled={blocked}
          onClick={() => {
            pendingFocus.current = null;
            onReset();
          }}
        >
          Начать обработку заново
        </button>
      </div>
      <section
        className="employee-card employee-operations"
        aria-labelledby="employee-warehouse-title"
      >
        <h2 id="employee-warehouse-title" ref={anchor} tabIndex={-1}>
          Счета и отгрузки
        </h2>
        {issueStores.length > 0 && (
          <div className="employee-issue-tools">
            {snapshot.invoiceSelectionAvailable === true && (
              <div className="employee-selected-entry">
                <p className="employee-muted">
                  Выберите товары из доступных резервов для нового счёта.
                </p>
                <button
                  type="button"
                  className="employee-button employee-primary"
                  disabled={blocked || !canIssueSelected}
                  onClick={openInvoice}
                >
                  Сформировать счёт
                </button>
              </div>
            )}
            <details
              className="employee-separate-issue"
              open={
                snapshot.invoiceSelectionAvailable !== true ? true : undefined
              }
            >
              <summary>Отдельный счёт по складу</summary>
              <div className="employee-warehouses">
                {issueStores.map((w) => (
                  <section
                    key={w.id}
                    className="employee-warehouse"
                    data-warehouse={w.id}
                    aria-label={w.name}
                  >
                    <h3>{w.name}</h3>
                    <p>
                      {w.drafts.reduce((n, d) => n + d.quantity, 0)} ед. ·{' '}
                      {moneyText(
                        w.drafts.reduce((n, d) => n + d.quantity * d.price, 0),
                      )}
                    </p>
                    <p className="employee-muted">
                      {[...new Set(w.drafts.map((d) => d.term))].join('; ')}
                    </p>
                    <button
                      type="button"
                      className="employee-button employee-secondary"
                      disabled={
                        blocked || snapshot.stage === 'received' || w.occupied
                      }
                      onClick={(e) =>
                        perform(
                          e.currentTarget,
                          'invoiced',
                          () => onIssue(w.id),
                          w.id,
                        )
                      }
                    >
                      Выставить счёт — {w.name}
                    </button>
                    {w.occupied && (
                      <p className="employee-muted">
                        Сначала завершите действующую партию.
                      </p>
                    )}
                  </section>
                ))}
              </div>
            </details>
          </div>
        )}
        {currentDocs.length === 0 && issueStores.length === 0 && (
          <p className="employee-muted">
            Нет счетов и товаров в резерве для выставления счёта.
          </p>
        )}
        <div className="employee-documents">
          {currentDocs.map((d) => {
            const combined = d.warehouseId === null;
            const parts = documentParts(d);
            return (
              <article
                key={d.documentId}
                id={'employee-batch-' + d.documentId}
                data-document-id={d.documentId}
                className="employee-batch employee-operation-invoice"
              >
                <div className="employee-invoice-head">
                  <div>
                    <h3 tabIndex={-1}>
                      {combined && parts.length > 1
                        ? 'Объединённый счёт'
                        : 'Счёт'}{' '}
                      {invoiceReference(snapshot, d)}
                    </h3>
                    <p className="employee-muted">
                      {batchLabels[d.stage]} · {moneyText(d.totalKopecks)} ·{' '}
                      {d.lines.length} поз.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="employee-button employee-secondary cabinet-download"
                    disabled={downloadDisabled || downloadBusy !== null}
                    onClick={() => onDownload(d)}
                    aria-label={'Скачать счёт (PDF), ' + d.number}
                  >
                    <Download size={18} aria-hidden="true" />
                    {downloadBusy === d.documentId
                      ? 'Скачиваем счёт…'
                      : 'Скачать счёт (PDF)'}
                  </button>
                </div>
                {d.stage === 'invoiced' && (
                  <div className="employee-actions">
                    <button
                      type="button"
                      data-batch-next
                      className="employee-button employee-primary"
                      disabled={blocked}
                      onClick={(e) =>
                        perform(
                          e.currentTarget,
                          'paid',
                          () => onBatchAction(d.documentId, 'pay'),
                          undefined,
                          d.documentId,
                        )
                      }
                    >
                      {combined
                        ? 'Подтвердить оплату всего счёта'
                        : 'Подтвердить оплату'}
                    </button>
                    <button
                      type="button"
                      className="employee-button employee-secondary"
                      disabled={blocked}
                      onClick={(e) =>
                        perform(
                          e.currentTarget,
                          'cancelled',
                          () => onBatchAction(d.documentId, 'cancel'),
                          undefined,
                          d.documentId,
                        )
                      }
                    >
                      {combined ? 'Отозвать весь счёт' : 'Отозвать счёт'}
                    </button>
                  </div>
                )}
                <div className="employee-part-list">
                  {parts.map((part) => {
                    const lines = d.lines.filter(
                      (l) => l.warehouseId === part.warehouseId,
                    );
                    const name =
                      snapshot.warehouses.find((w) => w.id === part.warehouseId)
                        ?.name ?? part.warehouseId;
                    const action = actions[part.stage];
                    const partAction =
                      action && action.action !== 'pay' ? action : null;
                    return (
                      <section
                        key={part.warehouseId}
                        id={
                          combined
                            ? 'employee-batch-' +
                              d.documentId +
                              '-' +
                              part.warehouseId
                            : undefined
                        }
                        data-fulfillment-warehouse={part.warehouseId}
                        className="employee-part-row"
                        aria-label={name}
                      >
                        <div>
                          <h3 tabIndex={-1}>{name}</h3>
                          <p className="employee-muted">
                            {lines.reduce((n, l) => n + l.quantity, 0)} ед.
                            {combined
                              ? ' · ' + moneyText(part.totalKopecks)
                              : ''}
                          </p>
                        </div>
                        <div className="employee-part-state">
                          <strong>
                            {part.stage === 'shipped'
                              ? 'Партия отгружена'
                              : batchLabels[part.stage]}
                          </strong>
                          <p className="employee-muted">
                            {part.shippedAt
                              ? 'Отгружено ' + localDate(part.shippedAt)
                              : part.plannedDate
                                ? 'До ' +
                                  part.plannedDate
                                    .split('-')
                                    .reverse()
                                    .join('.')
                                : [
                                    ...new Set(lines.map((l) => l.shippingEta)),
                                  ].join('; ')}
                          </p>
                        </div>
                        {partAction && (
                          <button
                            type="button"
                            data-batch-next
                            className="employee-button employee-primary"
                            disabled={blocked}
                            onClick={(e) =>
                              perform(
                                e.currentTarget,
                                partAction.action === 'prepare'
                                  ? 'preparing'
                                  : 'shipped',
                                () =>
                                  onBatchAction(
                                    d.documentId,
                                    partAction.action,
                                    combined ? part.warehouseId : undefined,
                                  ),
                                combined ? part.warehouseId : undefined,
                                d.documentId,
                              )
                            }
                          >
                            {partAction.label}
                          </button>
                        )}
                      </section>
                    );
                  })}
                </div>
                <details className="employee-invoice-detail">
                  <summary>Подробности счёта и этапы</summary>
                  <p className="employee-muted">
                    Номер документа в PDF: {d.number}
                  </p>
                  <p className="employee-muted">
                    Выставлен: {localDate(d.issuedAt)}
                    {d.paidAt
                      ? ' · Оплата отмечена: ' + localDate(d.paidAt)
                      : ''}
                    . Учебный счёт, не для оплаты.
                  </p>
                  {parts.map((part) => (
                    <div
                      className="employee-invoice-detail-part"
                      key={part.warehouseId}
                    >
                      <h4>
                        {
                          snapshot.warehouses.find(
                            (w) => w.id === part.warehouseId,
                          )?.name
                        }
                      </h4>
                      <BatchTimeline doc={part} />
                      {part.plannedDate && (
                        <p>
                          Плановый крайний срок отгрузки партии:{' '}
                          <time dateTime={part.plannedDate}>
                            {part.plannedDate.split('-').reverse().join('.')}
                          </time>
                        </p>
                      )}
                      <ul className="cabinet-batch-lines">
                        {d.lines
                          .filter((l) => l.warehouseId === part.warehouseId)
                          .map((l) => (
                            <li key={l.id}>
                              {l.clientName} · {l.quantity} {l.unit} ·{' '}
                              {moneyText(l.lineTotalKopecks)} · {l.shippingEta}
                            </li>
                          ))}
                      </ul>
                    </div>
                  ))}
                </details>
              </article>
            );
          })}
        </div>
        {cancelledDocs.length > 0 && (
          <details className="cabinet-cancelled-invoices">
            <summary>
              История отозванных счетов ({cancelledDocs.length})
            </summary>
            {cancelledDocs.map((d) => (
              <article
                key={d.documentId}
                className="employee-batch"
                data-document-id={d.documentId}
              >
                <strong>Счёт {invoiceReference(snapshot, d)} · Отозван</strong>
                <p>
                  {moneyText(d.totalKopecks)} · {localDate(d.cancelledAt!)}
                </p>
                <details className="cabinet-official-number">
                  <summary>Номер документа в PDF</summary>
                  <p>{d.number}</p>
                </details>
              </article>
            ))}
          </details>
        )}
        {downloadError && (
          <p role="alert" className="cabinet-error">
            {downloadError}
          </p>
        )}
      </section>
      <Positions
        items={v.items}
        catalogue={snapshot.catalogue}
        warehouses={snapshot.warehouses}
        documents={snapshot.documents}
        movements={snapshot.movements}
        renderActions={(item) => (
          <button
            type="button"
            className="employee-button employee-secondary"
            disabled={blocked}
            aria-label={'Распределить позицию ' + item.id}
            onClick={() => open(item)}
          >
            Распределить
          </button>
        )}
      />
      {activeInvoiceDraft && (
        <InvoiceEditor
          draft={activeInvoiceDraft}
          snapshot={snapshot}
          busy={busy}
          error={error}
          onIssueSelected={onIssueSelected}
          onRefresh={onRefresh}
          onClose={close}
        />
      )}
      {activeDraft && (
        <ItemEditor
          draft={activeDraft}
          snapshot={snapshot}
          busy={busy}
          error={error}
          onSelect={onSelect}
          onRefresh={onRefresh}
          onClose={close}
        />
      )}
    </div>
  );
}
