import { useEffect, useRef, useState } from 'react';
import type { Snapshot, Stage } from '../api';
import { moneyText } from '../order-format';
import './employee.css';

type InitialStage = 'received' | 'matching';

type EmployeePanelProps = {
  snapshot: Snapshot | null;
  busy: boolean;
  error: string | null;
  onCreate: (stage: InitialStage) => void;
  onAdvance: () => void;
  onRefresh: () => void;
  onExit: () => void;
};

const nextAction: Record<Exclude<Stage, 'shipped'>, string> = {
  received: 'Начать подбор',
  matching: 'Подготовить предложение',
  offer: 'Выставить счёт',
  invoiced: 'Подтвердить учебную оплату',
  paid: 'Начать подготовку к отгрузке',
  preparing: 'Отметить учебную отгрузку',
};

const dateFormatter = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'UTC',
  timeZoneName: 'short',
});

function InitialStageChoice({
  value,
  onChange,
  disabled,
  name,
}: {
  value: InitialStage;
  onChange: (stage: InitialStage) => void;
  disabled: boolean;
  name: string;
}) {
  return (
    <fieldset className="employee-choices" disabled={disabled}>
      <legend>Начальный этап</legend>
      <label className="employee-choice">
        <input
          type="radio"
          name={name}
          value="received"
          checked={value === 'received'}
          onChange={() => onChange('received')}
        />
        <span>
          Заявка получена <small>0 из 10 подобрано</small>
        </span>
      </label>
      <label className="employee-choice">
        <input
          type="radio"
          name={name}
          value="matching"
          checked={value === 'matching'}
          onChange={() => onChange('matching')}
        />
        <span>
          Подбираем товары <small>9 из 10 подобрано</small>
        </span>
      </label>
    </fieldset>
  );
}

function Confirmation({
  kind,
  busy,
  onCancel,
  onConfirm,
}: {
  kind: 'replace' | 'exit';
  busy: boolean;
  onCancel: () => void;
  onConfirm: (stage: InitialStage) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [stage, setStage] = useState<InitialStage>('received');
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    cancel.current?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, []);
  const close = () => {
    dialog.current?.close();
    onCancel();
  };
  const replace = kind === 'replace';
  return (
    <dialog
      ref={dialog}
      className="employee-dialog"
      aria-labelledby="employee-confirm-title"
      aria-describedby="employee-confirm-description"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <h2 id="employee-confirm-title">
        {replace ? 'Создать новую учебную сессию?' : 'Выйти из учебной сессии?'}
      </h2>
      <p id="employee-confirm-description">
        {replace
          ? 'Текущая сессия перестанет быть доступна в этом табе после создания новой. Существующая запись на сервере сохранится до истечения срока.'
          : 'Доступ из этого таба будет удалён, запись на сервере сохранится до истечения срока.'}
      </p>
      {replace && (
        <InitialStageChoice
          value={stage}
          onChange={setStage}
          disabled={busy}
          name="employee-replace-stage"
        />
      )}
      <div className="employee-actions">
        <button
          ref={cancel}
          className="employee-button employee-secondary"
          type="button"
          onClick={close}
        >
          {replace ? 'Отмена' : 'Остаться'}
        </button>
        <button
          className="employee-button employee-primary"
          type="button"
          disabled={busy}
          onClick={() => {
            if (busy) return;
            dialog.current?.close();
            onConfirm(stage);
          }}
        >
          {replace ? 'Создать новую сессию' : 'Выйти'}
        </button>
      </div>
    </dialog>
  );
}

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

function FinancialSummary({ snapshot }: { snapshot: Snapshot }) {
  const { view, stage } = snapshot;
  const paid = view.paymentStatus === 'paid';
  const fulfillment =
    view.fulfillmentStatus === 'shipped'
      ? `Отгружены ${view.matched} из ${view.count} позиций (демо)`
      : view.fulfillmentStatus === 'preparing'
        ? `Подготовка ${view.matched} позиций (демо)`
        : 'Не начата';
  const pending =
    stage === 'shipped'
      ? '1 позиция остаётся в подборе и не включена в учебную оплату и отгрузку.'
      : stage === 'preparing'
        ? '1 позиция остаётся в подборе, не оплачена и не включена в подготовку к отгрузке.'
        : paid
          ? '1 позиция остаётся в подборе и не входит в оплаченный учебный счёт.'
          : stage === 'received'
            ? 'Все позиции ожидают подбора. Сумма ещё не рассчитана.'
            : '1 позиция пока не включена в сумму. Итог всей заявки может измениться после подбора.';
  return (
    <section
      className="employee-card employee-financial"
      aria-labelledby="employee-finance-title"
    >
      <h2 id="employee-finance-title">
        {paid ? 'Сумма учебного счёта' : 'Предварительная сумма'}
      </h2>
      <p className="employee-amount">
        {view.totalKopecks === null
          ? 'Сумма ещё не рассчитана'
          : moneyText(view.totalKopecks)}
      </p>
      {paid && (
        <p className="employee-muted">
          За {view.matched} из {view.count} позиций
        </p>
      )}
      <p className="employee-count">
        Подобрано {view.matched} из {view.count}
      </p>
      <progress
        className="employee-progress"
        aria-label="Подобрано позиций"
        max={view.count}
        value={view.matched}
      />
      <dl className="employee-facts">
        <div>
          <dt>Оплата</dt>
          <dd>{view.paymentLabel}</dd>
        </div>
        {view.paidKopecks !== null && (
          <div>
            <dt>Оплачено (демо)</dt>
            <dd>{moneyText(view.paidKopecks)}</dd>
          </div>
        )}
        <div>
          <dt>Отгрузка</dt>
          <dd>{fulfillment}</dd>
        </div>
      </dl>
      {view.pending > 0 && <p className="employee-warning">{pending}</p>}
      <p className="employee-muted">
        Данные учебные. Реальной оплаты и отгрузки нет.
      </p>
    </section>
  );
}

function History({ snapshot }: { snapshot: Snapshot }) {
  return (
    <section className="employee-card" aria-labelledby="employee-history-title">
      <h2 id="employee-history-title">История учебной сессии</h2>
      <p className="employee-muted">
        Записи сервера в порядке сохранения. Время указано в UTC.
      </p>
      {snapshot.history.length === 0 ? (
        <p>Записей истории пока нет.</p>
      ) : (
        <ol className="employee-history" role="list">
          {snapshot.history.map((entry) => (
            <li key={entry.revision}>
              <div>
                <strong>
                  {snapshot.stages.find((stage) => stage.id === entry.stage)
                    ?.label ?? entry.stage}
                </strong>
                <span className="employee-muted">
                  {entry.revision === 0
                    ? 'Начальный этап'
                    : `Запись ${entry.revision + 1}`}
                </span>
              </div>
              <time dateTime={entry.at}>
                {dateFormatter.format(new Date(entry.at))}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default function EmployeePanel({
  snapshot,
  busy,
  error,
  onCreate,
  onAdvance,
  onRefresh,
  onExit,
}: EmployeePanelProps) {
  const [initial, setInitial] = useState<InitialStage>('received');
  const [confirmation, setConfirmation] = useState<'replace' | 'exit' | null>(
    null,
  );
  const [operation, setOperation] = useState<
    'create' | 'advance' | 'refresh' | null
  >(null);
  const terminalHeading = useRef<HTMLHeadingElement>(null);
  const advanceButton = useRef<HTMLButtonElement>(null);
  // A disabled native button can lose focus to BODY while the POST is pending.
  // Restore only the focus owned by this particular confirmed transition.
  const pendingFocus = useRef<{
    sessionId: string;
    revision: number;
    nextStage: Stage;
  } | null>(null);
  const session = snapshot?.sessionId ? snapshot : null;
  const stage = session?.stage;
  const sessionId = session?.sessionId;
  const revision = session?.revision;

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

  const create = (value: InitialStage) => {
    if (!busy) {
      pendingFocus.current = null;
      setOperation('create');
      onCreate(value);
    }
  };
  const currentIndex =
    session?.stages.findIndex((entry) => entry.id === session.stage) ?? -1;
  const current = session?.stages[currentIndex];
  const next = session?.stages[currentIndex + 1];

  return (
    <div className="employee-panel" aria-busy={busy}>
      {error && (
        <div className="employee-error" role="alert">
          <strong>{error}</strong>
          {session && (
            <p>
              Данные могут быть устаревшими. Обновите их перед следующим
              переходом.
            </p>
          )}
        </div>
      )}
      {!session ? (
        <section
          className="employee-card employee-create"
          aria-labelledby="employee-create-title"
        >
          <h2 id="employee-create-title">Создайте учебную сессию</h2>
          <p>
            Изменения будут видны в кабинете покупателя в этом табе. Сессия
            действует 24 часа.
          </p>
          <InitialStageChoice
            value={initial}
            onChange={setInitial}
            disabled={busy}
            name="employee-initial-stage"
          />
          <button
            type="button"
            className="employee-button employee-primary"
            disabled={busy}
            onClick={() => create(initial)}
          >
            {busy && operation === 'create'
              ? 'Создаём сессию…'
              : 'Создать учебную сессию'}
          </button>
          <p className="employee-muted">Настоящих платежей и отгрузок нет.</p>
        </section>
      ) : (
        <>
          <div className="employee-overview">
            <section
              className="employee-card employee-status-card"
              aria-labelledby="employee-stage-title"
            >
              <p className="employee-muted">
                {busy || error
                  ? 'Последнее полученное состояние'
                  : 'Текущий этап'}{' '}
                · Этап {currentIndex + 1} из {session.stages.length}
              </p>
              <h2 id="employee-stage-title">{current?.label}</h2>
              <p>{current?.description}</p>
              {stage === 'shipped' ? (
                <div className="employee-terminal">
                  <h3 ref={terminalHeading} tabIndex={-1}>
                    Этапы учебной сессии завершены
                  </h3>
                  <p>
                    Отмечена учебная отгрузка {session.view.matched} из{' '}
                    {session.view.count} позиций. Одна позиция остаётся в
                    подборе и не включена в учебную оплату и отгрузку.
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
                    {stage === 'invoiced' &&
                      session.view.totalKopecks !== null && (
                        <p>
                          Фиксируется учебная оплата{' '}
                          {moneyText(session.view.totalKopecks)} за{' '}
                          {session.view.matched} позиций. Реального платежа нет.
                        </p>
                      )}
                    {stage === 'preparing' && (
                      <p>
                        Отмечается учебная отгрузка {session.view.matched}{' '}
                        позиций. Одна остаётся в подборе.
                      </p>
                    )}
                    <button
                      type="button"
                      className="employee-button employee-primary"
                      ref={advanceButton}
                      disabled={busy || error !== null}
                      onClick={(event) => {
                        if (busy || error !== null) return;
                        pendingFocus.current =
                          document.activeElement === event.currentTarget &&
                          session.sessionId
                            ? {
                                sessionId: session.sessionId,
                                revision: session.revision,
                                nextStage: next.id,
                              }
                            : null;
                        setOperation('advance');
                        onAdvance();
                      }}
                    >
                      {busy && operation === 'advance'
                        ? 'Сохраняем этап…'
                        : nextAction[stage]}
                    </button>
                    <p className="employee-muted">
                      Изменение сохранится в учебной сессии и будет видно
                      покупателю.
                    </p>
                  </div>
                )
              )}
            </section>
            <FinancialSummary snapshot={session} />
          </div>
          <div className="employee-actions employee-session-actions">
            <button
              type="button"
              className="employee-button employee-secondary"
              disabled={busy}
              onClick={() => {
                if (!busy) {
                  pendingFocus.current = null;
                  setOperation('refresh');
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
              onClick={() => setConfirmation('replace')}
            >
              Новая учебная сессия
            </button>
            <button
              type="button"
              className="employee-button employee-secondary"
              disabled={busy}
              onClick={() => setConfirmation('exit')}
            >
              Выйти из сессии
            </button>
          </div>
          <section className="employee-card" aria-label="Этапы обработки">
            <div className="employee-timeline-desktop">
              <h2>Этапы обработки</h2>
              <StepList snapshot={session} />
            </div>
            <details className="employee-timeline-mobile">
              <summary>
                Все этапы обработки · {currentIndex + 1} из{' '}
                {session.stages.length}
              </summary>
              <StepList snapshot={session} />
            </details>
            <p className="employee-muted">
              Этапы до начала сессии показаны как предшествующие; история
              содержит только записи сервера.
            </p>
          </section>
          <History snapshot={session} />
          {confirmation && (
            <Confirmation
              kind={confirmation}
              busy={busy}
              onCancel={() => setConfirmation(null)}
              onConfirm={(value) => {
                setConfirmation(null);
                if (busy) return;
                if (confirmation === 'replace') create(value);
                else {
                  pendingFocus.current = null;
                  onExit();
                }
              }}
            />
          )}
        </>
      )}
    </div>
  );
}
