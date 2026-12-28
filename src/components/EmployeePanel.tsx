import { useEffect, useRef, useState } from 'react';
import type {
  Snapshot,
  Stage,
  Item,
  AddItemInput,
  PatchItemInput,
} from '../api';
import type { ReactNode } from 'react';
import Positions from './Positions';
import ItemEditor from './ItemEditor';
import type { EditDraft } from './ItemEditor';
import { moneyText } from '../order-format';
import './employee.css';

type EmployeePanelProps = {
  snapshot: Snapshot;
  busy: boolean;
  error: string | null;
  onAdvance: () => void;
  onRefresh: () => void;
  onReset: () => void;
  onAddItem: (
    input: AddItemInput,
    expectedRevision: number,
  ) => Promise<boolean>;
  onEditItem: (
    itemId: number,
    input: PatchItemInput,
    expectedRevision: number,
  ) => Promise<boolean>;
  onRemoveItem: (itemId: number, expectedRevision: number) => Promise<boolean>;
  onCancelInvoice: () => void;
  invoicePanel: ReactNode;
};

const nextAction: Record<Exclude<Stage, 'shipped'>, string> = {
  received: 'Начать подбор',
  matching: 'Выставить счёт',
  invoiced: 'Подтвердить оплату',
  paid: 'Начать подготовку к отгрузке',
  preparing: 'Отметить отгрузку',
};

function StepList({ snapshot }: { snapshot: Snapshot }) {
  const index = snapshot.stages.findIndex(
    (stage) => stage.id === snapshot.stage,
  );
  return (
    <ol className="employee-steps" role="list">
      {snapshot.stages.map((stage, i) => (
        <li
          key={stage.id}
          aria-current={i === index ? 'step' : undefined}
          className={
            i === index
              ? 'employee-step employee-current'
              : i < index
                ? 'employee-step employee-done'
                : 'employee-step'
          }
        >
          <span className="employee-marker" aria-hidden="true">
            {i + 1}
          </span>
          <div>
            <span className="employee-step-name">{stage.label}</span>
            <span className="employee-step-state">
              {i < index
                ? 'Пройден'
                : i === index
                  ? 'Текущий'
                  : i === index + 1
                    ? 'Следующий'
                    : 'Предстоит'}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}

export default function EmployeePanel({
  snapshot,
  busy,
  error,
  onAdvance,
  onRefresh,
  onReset,
  onAddItem,
  onEditItem,
  onRemoveItem,
  onCancelInvoice,
  invoicePanel,
}: EmployeePanelProps) {
  const [draft, setDraft] = useState<EditDraft | null>(null);
  const positionsHeading = useRef<HTMLDivElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const terminalHeading = useRef<HTMLHeadingElement>(null);
  const advanceButton = useRef<HTMLButtonElement>(null);
  // A disabled native button can lose focus to BODY while the POST is pending.
  // Restore only the focus owned by this particular confirmed transition.
  const pendingFocus = useRef<{
    sessionId: string;
    revision: number;
    nextStage: Stage;
  } | null>(null);
  const session = snapshot;
  const stage = session.stage;
  const sessionId = session.sessionId;
  const revision = session.revision;
  const editable = stage === 'received' || stage === 'matching';
  const blocked = busy || error !== null;
  const activeDraft = draft?.sessionId === sessionId ? draft : null;
  const cannotIssue = stage === 'matching' && session.view.matched === 0;
  const openEditor = (kind: EditDraft['kind'], item: Item | null) => {
    if (!editable || blocked) return;
    pendingFocus.current = null;
    editorTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setDraft({ sessionId, revision, stage, item, kind });
  };

  useEffect(() => {
    const cancel = () => {
      pendingFocus.current = null;
    };
    const onFocus = (event: FocusEvent) => {
      if (
        event.target !== advanceButton.current &&
        event.target !== document.body &&
        event.target !== document.documentElement
      )
        cancel();
    };
    const onPointer = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        !advanceButton.current?.contains(event.target)
      )
        cancel();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Tab') cancel();
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);

  useEffect(() => {
    const intent = pendingFocus.current;
    if (!intent) return;
    if (error !== null || sessionId !== intent.sessionId) {
      pendingFocus.current = null;
      return;
    }
    if (busy) return;
    pendingFocus.current = null;
    if (revision !== intent.revision + 1 || stage !== intent.nextStage) return;
    const active = document.activeElement;
    if (
      active !== document.body &&
      active !== document.documentElement &&
      active !== advanceButton.current
    )
      return;
    if (stage === 'shipped') terminalHeading.current?.focus();
    else advanceButton.current?.focus();
  }, [busy, error, sessionId, revision, stage]);

  const currentIndex = session.stages.findIndex(
    (entry) => entry.id === session.stage,
  );
  const current = session.stages[currentIndex];
  const next = session.stages[currentIndex + 1];

  return (
    <div className="employee-panel" aria-busy={busy}>
      {error && (
        <div className="employee-error" role="alert">
          <strong>{error}</strong>
          <p>
            Данные могут быть устаревшими. Обновите их перед следующим
            переходом.
          </p>
        </div>
      )}
      <div className="employee-overview">
        <section
          className="employee-card employee-status-card"
          aria-labelledby="employee-stage-title"
        >
          <p className="employee-muted">
            {busy || error ? 'Последнее полученное состояние' : 'Текущий этап'}{' '}
            · Этап {currentIndex + 1} из {session.stages.length}
          </p>
          <h2 id="employee-stage-title">{current?.label}</h2>

          {stage === 'shipped' ? (
            <div className="employee-terminal">
              <h3 ref={terminalHeading} tabIndex={-1}>
                Обработка позиций счёта завершена
              </h3>
              <p>
                Отмечена отгрузка {session.view.matched} из {session.view.count}{' '}
                позиций.{' '}
                {session.view.pending > 0 &&
                  `Не включено в оплату и отгрузку: ${session.view.pending}.`}
              </p>
            </div>
          ) : (
            stage &&
            next && (
              <div className="employee-next">
                <h3>Следующее действие</h3>
                <p className="employee-transition">
                  {current?.label} → {next.label}
                </p>
                {stage === 'invoiced' && session.view.totalKopecks !== null && (
                  <p>
                    Фиксируется оплата {moneyText(session.view.totalKopecks)} за{' '}
                    {session.view.matched} позиций.
                  </p>
                )}
                {stage === 'preparing' && (
                  <p>
                    Отмечается отгрузка {session.view.matched} позиций.{' '}
                    {session.view.pending > 0 &&
                      `В подборе: ${session.view.pending}.`}
                  </p>
                )}
                <button
                  type="button"
                  className="employee-button employee-primary"
                  ref={advanceButton}
                  disabled={blocked || cannotIssue}
                  onClick={(event) => {
                    if (blocked || cannotIssue) return;
                    pendingFocus.current =
                      document.activeElement === event.currentTarget &&
                      session.sessionId
                        ? {
                            sessionId: session.sessionId,
                            revision: session.revision,
                            nextStage: next.id,
                          }
                        : null;
                    onAdvance();
                  }}
                >
                  {nextAction[stage]}
                </button>
                {cannotIssue && (
                  <p className="employee-warning">
                    Для выставления счёта подберите хотя бы одну позицию.
                  </p>
                )}
                {stage === 'invoiced' && (
                  <button
                    type="button"
                    className="employee-button employee-secondary"
                    disabled={blocked}
                    onClick={() => {
                      if (!blocked) {
                        pendingFocus.current = null;
                        onCancelInvoice();
                      }
                    }}
                  >
                    Отозвать счёт
                  </button>
                )}
              </div>
            )
          )}
        </section>
        {invoicePanel}
      </div>
      <div className="employee-actions">
        <button
          type="button"
          className="employee-button employee-secondary"
          disabled={busy}
          onClick={() => {
            if (!busy) {
              pendingFocus.current = null;
              onRefresh();
            }
          }}
        >
          Обновить данные
        </button>
        <button
          type="button"
          className="employee-button employee-secondary"
          disabled={busy}
          onClick={() => {
            if (!busy) {
              pendingFocus.current = null;
              onReset();
            }
          }}
        >
          Начать обработку заново
        </button>
      </div>
      <section className="employee-card" aria-label="Этапы обработки">
        <div className="employee-timeline-desktop">
          <h2>Этапы обработки</h2>
          <StepList snapshot={session} />
        </div>
        <details className="employee-timeline-mobile">
          <summary>
            Все этапы обработки · {currentIndex + 1} из {session.stages.length}
          </summary>
          <StepList snapshot={session} />
        </details>
      </section>
      <div
        className="employee-items-toolbar"
        ref={positionsHeading}
        tabIndex={-1}
      >
        <p className="employee-muted">
          {editable
            ? stage === 'received'
              ? 'Добавляйте и уточняйте товары заявки. Предложения поставщиков доступны на этапе подбора.'
              : 'Добавляйте товары, уточняйте количество и предложения поставщиков.'
            : stage === 'invoiced'
              ? 'Для изменения товаров сначала отзовите неоплаченный счёт.'
              : 'После подтверждения оплаты товары и счёт нельзя изменять.'}
        </p>
        {editable && (
          <button
            type="button"
            className="employee-button employee-primary"
            disabled={blocked || session.view.count >= 100}
            onClick={() => openEditor('add', null)}
          >
            Добавить товар
          </button>
        )}
        {editable && session.view.count >= 100 && (
          <p className="employee-muted">Достигнут предел в 100 позиций.</p>
        )}
      </div>
      <Positions
        items={session.view.items}
        renderActions={
          editable
            ? (item) => (
                <>
                  <button
                    type="button"
                    className="employee-button employee-secondary"
                    disabled={blocked}
                    aria-label={`Редактировать позицию ${item.id}`}
                    onClick={() => openEditor('edit', item)}
                  >
                    Редактировать
                  </button>
                  <button
                    type="button"
                    className="employee-button employee-secondary employee-remove"
                    disabled={blocked}
                    aria-label={`Удалить позицию ${item.id}`}
                    onClick={() => openEditor('remove', item)}
                  >
                    Удалить
                  </button>
                </>
              )
            : undefined
        }
      />
      {activeDraft && (
        <ItemEditor
          draft={activeDraft}
          snapshot={snapshot}
          busy={busy}
          error={error}
          onAdd={onAddItem}
          onEdit={onEditItem}
          onRemove={onRemoveItem}
          onRefresh={onRefresh}
          onClose={() => {
            const trigger = editorTrigger.current;
            editorTrigger.current = null;
            setDraft(null);
            requestAnimationFrame(() => {
              if (
                document.activeElement !== document.body &&
                document.activeElement !== document.documentElement
              )
                return;
              if (trigger?.isConnected && !trigger.matches(':disabled'))
                trigger.focus();
              else positionsHeading.current?.focus();
            });
          }}
        />
      )}
    </div>
  );
}
