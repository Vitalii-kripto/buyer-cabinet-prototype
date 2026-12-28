import { useRef, useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import type {
  Snapshot,
  Item,
  WarehouseId,
  SelectionInput,
  BatchAction,
  Document,
} from '../api';
import { moneyText } from '../order-format';
import { offerEta, documentTerms } from '../delivery-terms';
import Positions from './Positions';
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
  invoicePanel: ReactNode;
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
  preparing: { action: 'ship', label: 'Отметить отгрузку' },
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
  invoicePanel,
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
  const selectedDocs = snapshot.documents.filter((d) => d.warehouseId === null);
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
      <div className="employee-overview">
        <section
          className="employee-card employee-status-card"
          aria-labelledby="employee-stage-title"
        >
          <p className="employee-muted">Статус заявки</p>
          <h2 id="employee-stage-title">{v.statusLabel}</h2>
          <p>
            Полностью отгружено позиций: {v.fulfilledPositions} из {v.count}
          </p>
          {v.partial && (
            <p className="employee-warning">
              Часть заявки ещё ожидает подбора или отгрузки.
            </p>
          )}
          {v.complete && (
            <p className="employee-terminal">
              Обработка заявки завершена. Отгружено единиц: {v.shippedQuantity}.
            </p>
          )}
          <dl className="employee-summary">
            {[
              { label: 'Выбрано', qty: v.selectedQuantity },
              { label: 'В резерве', qty: v.reservedQuantity },
              { label: 'В счетах', qty: v.invoicedQuantity },
              { label: 'Оплачено', qty: v.paidQuantity },
              { label: 'Отгружено', qty: v.shippedQuantity },
            ].map((x) => (
              <div key={x.label}>
                <dt>{x.label}</dt>
                <dd>{x.qty} ед.</dd>
              </div>
            ))}
          </dl>
          {snapshot.stage === 'received' && (
            <button
              className="employee-button employee-primary"
              type="button"
              disabled={blocked}
              onClick={(e) => perform(e.currentTarget, 'started', onStart)}
            >
              Начать подбор
            </button>
          )}
        </section>
        {invoicePanel}
      </div>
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
        className="employee-card"
        aria-labelledby="employee-warehouse-title"
      >
        <h2 id="employee-warehouse-title" ref={anchor} tabIndex={-1}>
          Склады и отгрузки
        </h2>
        {snapshot.invoiceSelectionAvailable === true && (
          <div className="employee-selected-entry">
            <div>
              <strong>Счёт на выбранные товары</strong>
              <p className="employee-muted">
                Можно объединить резерв из разных складов или выбрать отдельные
                позиции.
              </p>
              {!canIssueSelected && (
                <p className="employee-muted">
                  Нет доступных строк резерва для нового счёта.
                </p>
              )}
            </div>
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
        <div
          className={
            'employee-warehouses' +
            (snapshot.warehouses.length === 3 ? ' employee-three-stores' : '')
          }
        >
          {snapshot.warehouses.map((w) => {
            const drafts = snapshot.view.items.flatMap((i) =>
              i.allocations
                .filter((a) => a.warehouseId === w.id && a.draft > 0)
                .map((a) => ({
                  quantity: a.draft,
                  term: offerEta(i.id),
                  price:
                    snapshot.catalogue.find((p) => p.id === i.id)
                      ?.unitPriceKopecks ?? 0,
                })),
            );
            const total = drafts.reduce((s, a) => s + a.quantity * a.price, 0);
            const docs = snapshot.documents.filter(
              (d) => d.warehouseId === w.id,
            );
            const active = occupiedWarehouse(snapshot.documents, w.id);
            return (
              <section
                key={w.id}
                className="employee-warehouse"
                data-warehouse={w.id}
                aria-label={w.name}
              >
                <h3>{w.name}</h3>
                {drafts.length > 0 && (
                  <p className="employee-muted">
                    Сроки по товарам в резерве:{' '}
                    {[...new Set(drafts.map((a) => a.term))].join('; ')}
                  </p>
                )}
                <p>
                  Резерв до счёта: {drafts.reduce((s, a) => s + a.quantity, 0)}{' '}
                  ед. · {moneyText(total)}
                </p>
                <button
                  className="employee-button employee-primary"
                  type="button"
                  disabled={
                    blocked ||
                    snapshot.stage === 'received' ||
                    active ||
                    !drafts.length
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
                {active && (
                  <p className="employee-muted">
                    Сначала завершите действующую отгрузку этого склада или
                    отзовите неоплаченный счёт.
                  </p>
                )}
                {docs.map((d) => {
                  const next = actions[d.stage];
                  return (
                    <article
                      key={d.documentId}
                      id={'employee-batch-' + d.documentId}
                      className="employee-batch"
                    >
                      <h3 tabIndex={-1}>{batchLabels[d.stage]}</h3>
                      <p className="employee-muted">{d.number}</p>
                      <p>
                        {moneyText(d.totalKopecks)} · Позиций: {d.lines.length}{' '}
                        · Единиц:{' '}
                        {d.lines.reduce((sum, l) => sum + l.quantity, 0)}
                      </p>
                      <p className="employee-muted">
                        Сроки по товарам: {documentTerms(d).join('; ')}
                      </p>
                      <BatchTimeline doc={d} />
                      {d.plannedDate && (
                        <p>
                          Плановый крайний срок отгрузки партии:{' '}
                          <time dateTime={d.plannedDate}>
                            {d.plannedDate.split('-').reverse().join('.')}
                          </time>
                        </p>
                      )}
                      {d.paidAt && (
                        <p className="employee-muted">
                          Оплата отмечена:{' '}
                          <time dateTime={d.paidAt}>{localDate(d.paidAt)}</time>
                        </p>
                      )}
                      {d.shippedAt && (
                        <p className="employee-muted">
                          Отгрузка отмечена:{' '}
                          <time dateTime={d.shippedAt}>
                            {localDate(d.shippedAt)}
                          </time>
                        </p>
                      )}
                      {next && (
                        <button
                          type="button"
                          data-batch-next
                          className="employee-button employee-primary"
                          disabled={blocked}
                          onClick={(e) =>
                            perform(
                              e.currentTarget,
                              next.action === 'pay'
                                ? 'paid'
                                : next.action === 'prepare'
                                  ? 'preparing'
                                  : 'shipped',
                              () => onBatchAction(d.documentId, next.action),
                              w.id,
                              d.documentId,
                            )
                          }
                        >
                          {next.label}
                        </button>
                      )}
                      {d.stage === 'invoiced' && (
                        <button
                          type="button"
                          className="employee-button employee-secondary"
                          disabled={blocked}
                          onClick={(e) =>
                            perform(
                              e.currentTarget,
                              'cancelled',
                              () => onBatchAction(d.documentId, 'cancel'),
                              w.id,
                              d.documentId,
                            )
                          }
                        >
                          Отозвать счёт
                        </button>
                      )}
                    </article>
                  );
                })}
              </section>
            );
          })}
        </div>
        {selectedDocs.length > 0 && (
          <section
            className="employee-selected-invoices"
            aria-labelledby="employee-selected-title"
          >
            <h2 id="employee-selected-title">Счета на выбранные товары</h2>
            {selectedDocs.map((d) => (
              <article
                key={d.documentId}
                id={'employee-batch-' + d.documentId}
                className="employee-batch employee-selected-invoice"
              >
                <h3 tabIndex={-1}>
                  Счёт {d.number} · {batchLabels[d.stage]}
                </h3>
                <p>
                  {moneyText(d.totalKopecks)} · Строк: {d.lines.length} ·
                  Складов: {d.parts.length}
                </p>
                {d.stage === 'invoiced' && (
                  <div className="employee-actions">
                    <button
                      type="button"
                      className="employee-button employee-primary"
                      data-batch-next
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
                      Подтвердить оплату всего счёта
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
                      Отозвать весь счёт
                    </button>
                  </div>
                )}
                {d.paidAt && (
                  <p className="employee-muted">
                    Оплата всего счёта отмечена:{' '}
                    <time dateTime={d.paidAt}>{localDate(d.paidAt)}</time>
                  </p>
                )}
                {d.stage === 'cancelled' && (
                  <p className="employee-muted">
                    Счёт отозван; резерв по нему освобождён.
                  </p>
                )}
                <div className="employee-selected-parts">
                  {d.parts.map((part) => {
                    const name =
                      snapshot.warehouses.find((w) => w.id === part.warehouseId)
                        ?.name ?? part.warehouseId;
                    const lines = d.lines.filter(
                      (l) => l.warehouseId === part.warehouseId,
                    );
                    const next =
                      part.stage === 'paid'
                        ? {
                            action: 'prepare' as const,
                            label: 'Начать подготовку к отгрузке',
                            expected: 'preparing',
                          }
                        : part.stage === 'preparing'
                          ? {
                              action: 'ship' as const,
                              label: 'Отметить отгрузку',
                              expected: 'shipped',
                            }
                          : null;
                    return (
                      <section
                        key={part.warehouseId}
                        id={
                          'employee-batch-' +
                          d.documentId +
                          '-' +
                          part.warehouseId
                        }
                        className="employee-batch employee-selected-part"
                        data-fulfillment-warehouse={part.warehouseId}
                        aria-label={name}
                      >
                        <h3 tabIndex={-1}>
                          {name} · {batchLabels[part.stage]}
                        </h3>
                        <p>
                          {moneyText(part.totalKopecks)} · Строк: {lines.length}{' '}
                          · Единиц:{' '}
                          {lines.reduce((sum, l) => sum + l.quantity, 0)}
                        </p>
                        <p className="employee-muted">
                          Сроки по товарам:{' '}
                          {[...new Set(lines.map((l) => l.shippingEta))].join(
                            '; ',
                          )}
                        </p>
                        <BatchTimeline doc={part} />
                        {part.plannedDate && (
                          <p>
                            Плановый крайний срок отгрузки партии:{' '}
                            <time dateTime={part.plannedDate}>
                              {part.plannedDate.split('-').reverse().join('.')}
                            </time>
                          </p>
                        )}
                        {part.shippedAt && (
                          <p className="employee-muted">
                            Отгрузка отмечена:{' '}
                            <time dateTime={part.shippedAt}>
                              {localDate(part.shippedAt)}
                            </time>
                          </p>
                        )}
                        {next && (
                          <button
                            type="button"
                            data-batch-next
                            className="employee-button employee-primary"
                            disabled={blocked}
                            onClick={(e) =>
                              perform(
                                e.currentTarget,
                                next.expected,
                                () =>
                                  onBatchAction(
                                    d.documentId,
                                    next.action,
                                    part.warehouseId,
                                  ),
                                part.warehouseId,
                                d.documentId,
                              )
                            }
                          >
                            {next.label}
                          </button>
                        )}
                      </section>
                    );
                  })}
                </div>
              </article>
            ))}
          </section>
        )}
      </section>
      <Positions
        items={v.items}
        catalogue={snapshot.catalogue}
        warehouses={snapshot.warehouses}
        documents={snapshot.documents}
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
