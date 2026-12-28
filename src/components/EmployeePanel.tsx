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
import Positions from './Positions';
import ItemEditor from './ItemEditor';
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
  onBatchAction: (documentId: string, action: BatchAction) => void;
  invoicePanel: ReactNode;
};
const batchLabels = {
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
  cancelled: 'Счёт отозван',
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
function BatchTimeline({ doc }: { doc: Document }) {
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
  onBatchAction,
  invoicePanel,
}: Props) {
  const [draft, setDraft] = useState<EditDraft | null>(null);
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
    if (!doc || doc.stage !== intent.expected) return;
    const section = document.getElementById('employee-batch-' + doc.documentId);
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
  function close() {
    const previous = trigger.current;
    setDraft(null);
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
        <div className="employee-warehouses">
          {snapshot.warehouses.map((w) => {
            const drafts = snapshot.view.items.flatMap((i) =>
              i.allocations
                .filter((a) => a.warehouseId === w.id && a.draft > 0)
                .map((a) => ({
                  quantity: a.draft,
                  price:
                    snapshot.catalogue.find((p) => p.id === i.id)
                      ?.unitPriceKopecks ?? 0,
                })),
            );
            const total = drafts.reduce((s, a) => s + a.quantity * a.price, 0);
            const docs = snapshot.documents.filter(
              (d) => d.warehouseId === w.id,
            );
            const active = docs.some(
              (d) => d.stage !== 'shipped' && d.stage !== 'cancelled',
            );
            return (
              <section
                key={w.id}
                className="employee-warehouse"
                data-warehouse={w.id}
                aria-label={w.name}
              >
                <h3>{w.name}</h3>
                <p className="employee-muted">
                  Ожидаемый срок: {w.leadBusinessDays} раб. дн. после оплаты
                </p>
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
                    Сначала завершите или отзовите действующий счёт этого
                    склада.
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
                      <BatchTimeline doc={d} />
                      {d.plannedDate && (
                        <p>
                          Плановая дата отгрузки:{' '}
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
      </section>
      <Positions
        items={v.items}
        catalogue={snapshot.catalogue}
        warehouses={snapshot.warehouses}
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
