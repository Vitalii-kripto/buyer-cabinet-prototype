import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Package } from 'lucide-react';
import {
  ApiError,
  advance,
  createSession,
  downloadInvoice,
  getDemo,
  getSession,
} from './api';
import type { Snapshot, Stage } from './api';
import { sessionCredentialsSchema, stageIds, stageLabels } from './types';
import type { SessionCredentials } from './types';
import StatusOverview, { StageTimeline } from './components/StatusOverview';
import InvoiceSummary from './components/InvoiceSummary';
import PayerDetails from './components/PayerDetails';
import Positions from './components/Positions';
import EmployeePanel from './components/EmployeePanel';

const storageKey = 'buyer-cabinet-v2-session';
type Role = 'buyer' | 'employee';
const currentRole = (): Role =>
  location.hash === '#/employee' ? 'employee' : 'buyer';
function restoreSession(): {
  session: SessionCredentials | null;
  invalid: boolean;
  storageWarning: boolean;
} {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(storageKey);
  } catch {
    return { session: null, invalid: false, storageWarning: true };
  }
  if (raw === null)
    return { session: null, invalid: false, storageWarning: false };
  try {
    return {
      session: sessionCredentialsSchema.parse(JSON.parse(raw)),
      invalid: false,
      storageWarning: false,
    };
  } catch {
    return { session: null, invalid: true, storageWarning: false };
  }
}
function message(
  error: unknown,
  operation: 'read' | 'create' | 'advance' | 'download',
): string {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 429)
    return 'Сейчас достигнут лимит учебных сессий. Попробуйте позже.';
  if (status === 403)
    return 'В этой сессии доступен только просмотр. Изменение этапа недоступно.';
  if (operation === 'advance')
    return status === 409
      ? 'Состояние сессии изменилось. Обновите данные перед следующим действием.'
      : 'Не удалось подтвердить сохранение этапа. Обновите данные, чтобы проверить результат.';
  if (operation === 'create')
    return 'Не удалось подтвердить создание сессии. Возможно, она уже создана на сервере. Новый запрос может создать отдельную сессию.';
  if (operation === 'download')
    return 'Не удалось скачать счёт. Повторите попытку.';
  return 'Не удалось получить актуальные данные. Проверьте соединение и повторите.';
}
const inaccessible = (e: unknown) =>
  e instanceof ApiError && (e.status === 401 || e.status === 404);

export default function App() {
  const [role, setRole] = useState<Role>(currentRole);
  const [restored] = useState(restoreSession);
  const [session, setSession] = useState<SessionCredentials | null>(
    restored.session,
  );
  const [invalid, setInvalid] = useState(restored.invalid);
  const [storageWarning, setStorageWarning] = useState(restored.storageWarning);
  const [navigationWarning, setNavigationWarning] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusNext = useRef(false);
  const mutationRef = useRef(false);
  const abortWorkspace = useRef<(() => void) | null>(null);
  const roleRef = useRef(role);
  useEffect(() => {
    if (restored.invalid) {
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        setStorageWarning(true);
      }
    }
  }, [restored]);
  useEffect(() => {
    const onHash = () => {
      const next = currentRole();
      if (next === roleRef.current) return;
      if (mutationRef.current) setNavigationWarning(true);
      abortWorkspace.current?.();
      roleRef.current = next;
      focusNext.current = true;
      setRole(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (focusNext.current) {
      headingRef.current?.focus();
      focusNext.current = false;
    }
  }, [role]);
  function saveSession(next: SessionCredentials | null) {
    let failed = false;
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      failed = true;
    }
    setStorageWarning(failed);
    setSession(next);
    setReadOnly(false);
  }
  function expire() {
    abortWorkspace.current?.();
    saveSession(null);
    setInvalid(true);
  }
  function leave() {
    abortWorkspace.current?.();
    saveSession(null);
    setInvalid(false);
  }
  function navigate(event: React.MouseEvent<HTMLAnchorElement>) {
    if (
      mutationRef.current &&
      !window.confirm(
        'Запрос мог сохраниться на сервере. Перейти на другую страницу?',
      )
    )
      event.preventDefault();
  }
  return (
    <>
      <header className="cabinet-header">
        <div className="cabinet-header-inner">
          <div className="cabinet-brand">
            <span className="cabinet-brand-icon">
              <Package size={20} aria-hidden="true" />
            </span>
            <span>Кабинет покупателя</span>
          </div>
          <span className="cabinet-header-note">Учебный прототип</span>
          <nav className="cabinet-nav" aria-label="Режим кабинета">
            <a
              href="#/"
              aria-current={role === 'buyer' ? 'page' : undefined}
              onClick={navigate}
            >
              Покупатель
            </a>
            <a
              href="#/employee"
              aria-current={role === 'employee' ? 'page' : undefined}
              onClick={navigate}
            >
              Сотрудник
            </a>
          </nav>
        </div>
      </header>
      <main className="cabinet-main">
        {storageWarning && (
          <p role="alert" className="cabinet-error">
            Хранилище вкладки недоступно. Восстановление сессии после обновления
            не гарантируется.
          </p>
        )}
        {navigationWarning && (
          <p role="status" className="cabinet-stale">
            Запрос мог сохраниться на сервере. Текущее состояние проверяется при
            обновлении.{' '}
            <button
              type="button"
              className="cabinet-control"
              onClick={() => setNavigationWarning(false)}
            >
              Понятно
            </button>
          </p>
        )}
        {invalid ? (
          <>
            <h1 ref={headingRef} tabIndex={-1}>
              Учебная сессия недоступна
            </h1>
            <p role="alert" className="cabinet-error">
              Сессия недоступна или срок её действия истёк. Создайте новую
              сессию или вернитесь к публичному просмотру.
            </p>
            <div className="cabinet-controls">
              <a
                className="cabinet-control"
                href="#/employee"
                onClick={() => setInvalid(false)}
              >
                Создать учебную сессию
              </a>
              <a
                className="cabinet-control"
                href="#/"
                onClick={() => setInvalid(false)}
              >
                Публичный просмотр
              </a>
            </div>
          </>
        ) : (
          <Workspace
            key={role + ':' + (session?.sessionId ?? 'public')}
            role={role}
            session={session}
            headingRef={headingRef}
            mutationRef={mutationRef}
            abortWorkspace={abortWorkspace}
            readOnly={readOnly}
            onDenied={() => setReadOnly(true)}
            onSession={(next) => {
              saveSession(next);
              setInvalid(false);
            }}
            onExpire={expire}
            onLeave={leave}
          />
        )}
        <footer className="cabinet-footer">
          Учебный прототип · данные вымышлены · настоящих платежей и отгрузок
          нет
        </footer>
      </main>
    </>
  );
}

type WorkspaceProps = {
  role: Role;
  session: SessionCredentials | null;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  mutationRef: React.RefObject<boolean>;
  abortWorkspace: React.RefObject<(() => void) | null>;
  readOnly: boolean;
  onDenied: () => void;
  onSession: (s: SessionCredentials) => void;
  onExpire: () => void;
  onLeave: () => void;
};
function Workspace({
  role,
  session,
  headingRef,
  mutationRef,
  abortWorkspace,
  readOnly,
  onDenied,
  onSession,
  onExpire,
  onLeave,
}: WorkspaceProps) {
  const [stage, setStage] = useState<Stage>('matching');
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(role === 'buyer' || !!session);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [fresh, setFresh] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const readRef = useRef<AbortController | null>(null);
  const writeRef = useRef<AbortController | null>(null);
  const downloadRef = useRef<AbortController | null>(null);
  const revisionRef = useRef(-1);
  const token = session
    ? role === 'employee'
      ? session.employeeToken
      : session.readerToken
    : undefined;
  const sessionId = session?.sessionId;
  const expireRef = useRef(onExpire);
  useEffect(() => {
    expireRef.current = onExpire;
  }, [onExpire]);
  useLayoutEffect(() => {
    const abort = () => {
      readRef.current?.abort();
      writeRef.current?.abort();
      downloadRef.current?.abort();
      mutationRef.current = false;
    };
    abortWorkspace.current = abort;
    return () => {
      abort();
      if (abortWorkspace.current === abort) abortWorkspace.current = null;
    };
  }, [abortWorkspace, mutationRef]);
  useEffect(() => {
    if (role === 'employee' && !sessionId) {
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    readRef.current = controller;
    setBusy(true);
    setFresh(false);
    setError(null);
    setNotice('');
    const promise =
      sessionId && token
        ? getSession(sessionId, token, controller.signal)
        : getDemo(stage, controller.signal);
    promise
      .then((s) => {
        if (controller.signal.aborted) return;
        if (sessionId && s.revision < revisionRef.current)
          throw new ApiError(409, 'STALE_RESPONSE');
        revisionRef.current = s.revision;
        setSnapshot(s);
        setFresh(true);
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (sessionId && inaccessible(e)) {
          expireRef.current();
          return;
        }
        setError(message(e, 'read'));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          readRef.current = null;
          setBusy(false);
        }
      });
    return () => controller.abort();
  }, [role, sessionId, token, stage, reload]);
  // The local expiry time only triggers server revalidation; the API decides validity.
  useEffect(() => {
    if (!session) return;
    const remaining = Date.parse(session.expiresAt) - Date.now();
    if (remaining <= 0) return; // initial GET already validates it
    let timer: ReturnType<typeof setTimeout>;
    const revalidate = () => {
      if (writeRef.current) {
        timer = setTimeout(revalidate, 250);
        return;
      }
      readRef.current?.abort();
      downloadRef.current?.abort();
      downloadRef.current = null;
      setDownloadBusy(false);
      setSnapshot(null);
      setFresh(false);
      setBusy(true);
      setReload((n) => n + 1);
    };
    timer = setTimeout(revalidate, remaining + 100);
    return () => clearTimeout(timer);
  }, [session]);
  function refresh() {
    if (writeRef.current) return;
    readRef.current?.abort();
    downloadRef.current?.abort();
    downloadRef.current = null;
    setDownloadBusy(false);
    setDownloadError(null);
    setFresh(false);
    setBusy(true);
    setReload((n) => n + 1);
  }
  function choose(value: Stage) {
    if (value === stage) return;
    readRef.current?.abort();
    downloadRef.current?.abort();
    downloadRef.current = null;
    setDownloadBusy(false);
    setDownloadError(null);
    setSnapshot(null);
    setFresh(false);
    setBusy(true);
    setStage(value);
  }
  async function create(initialStage: 'received' | 'matching') {
    if (role !== 'employee' || writeRef.current || readRef.current) return;
    const controller = new AbortController();
    writeRef.current = controller;
    mutationRef.current = true;
    setBusy(true);
    setError(null);
    setNotice('Создаём сессию…');
    try {
      const result = await createSession(initialStage, controller.signal);
      if (controller.signal.aborted) return;
      const { sessionId, readerToken, employeeToken, expiresAt } = result;
      onSession({ sessionId, readerToken, employeeToken, expiresAt });
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(message(e, 'create'));
        setNotice('');
      }
    } finally {
      if (!controller.signal.aborted) {
        writeRef.current = null;
        mutationRef.current = false;
        setBusy(false);
      }
    }
  }
  async function next() {
    if (
      role !== 'employee' ||
      !session ||
      !snapshot ||
      snapshot.sessionId !== session.sessionId ||
      !fresh ||
      readOnly ||
      error ||
      snapshot.stage === 'shipped' ||
      writeRef.current ||
      readRef.current
    )
      return;
    const controller = new AbortController();
    writeRef.current = controller;
    mutationRef.current = true;
    setBusy(true);
    setFresh(false);
    setError(null);
    setNotice('Сохраняем этап…');
    try {
      const result = await advance(
        session.sessionId,
        session.employeeToken,
        snapshot.revision,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (
        stageIds.indexOf(result.stage) !==
        stageIds.indexOf(snapshot.stage) + 1
      )
        throw new ApiError(502, 'INVALID_RESPONSE');
      revisionRef.current = result.revision;
      setSnapshot(result);
      setFresh(true);
      setNotice('Этап сохранён: ' + stageLabels[result.stage]);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (inaccessible(e)) {
        onExpire();
        return;
      }
      if (e instanceof ApiError && e.status === 403) onDenied();
      setNotice('');
      setError(message(e, 'advance'));
    } finally {
      if (!controller.signal.aborted) {
        writeRef.current = null;
        mutationRef.current = false;
        setBusy(false);
      }
    }
  }
  async function download() {
    if (
      role !== 'buyer' ||
      !snapshot ||
      !fresh ||
      busy ||
      downloadRef.current ||
      !snapshot.view.invoiceAvailable
    )
      return;
    const controller = new AbortController();
    downloadRef.current = controller;
    setDownloadBusy(true);
    setDownloadError(null);
    setNotice('');
    try {
      await downloadInvoice(snapshot, session?.readerToken, controller.signal);
      if (!controller.signal.aborted) setNotice('Файл передан браузеру.');
    } catch (e) {
      if (controller.signal.aborted) return;
      if (session && inaccessible(e)) {
        onExpire();
        return;
      }
      if (e instanceof ApiError && e.status === 409) {
        setFresh(false);
        setError('Счёт сейчас недоступен. Обновите данные.');
      }
      setDownloadError(message(e, 'download'));
    } finally {
      if (!controller.signal.aborted) {
        downloadRef.current = null;
        setDownloadBusy(false);
      }
    }
  }
  function exit() {
    if (
      role === 'buyer' &&
      !window.confirm(
        'Выйти из учебной сессии? Доступ из этого таба будет удалён, запись на сервере сохранится до истечения срока.',
      )
    )
      return;
    if (
      writeRef.current &&
      !window.confirm('Запрос мог сохраниться на сервере. Всё равно выйти?')
    )
      return;
    onLeave();
  }
  const expiry = session
    ? new Date(session.expiresAt).toLocaleString('ru-RU', {
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : '';
  const initialLoading =
    busy && snapshot === null && (role === 'buyer' || !!session);
  const visibleSnapshot =
    snapshot &&
    (session
      ? snapshot.sessionId === session.sessionId
      : snapshot.sessionId === null && snapshot.stage === stage)
      ? snapshot
      : null;
  return (
    <>
      <div className="cabinet-heading">
        <h1 ref={headingRef} tabIndex={-1}>
          {role === 'employee'
            ? 'Кабинет сотрудника'
            : visibleSnapshot
              ? 'Заявка № ' + visibleSnapshot.orderNumber
              : 'Кабинет покупателя'}
        </h1>
        {visibleSnapshot && (
          <p>
            {role === 'employee'
              ? 'Демонстрационное управление заявкой № ' +
                visibleSnapshot.orderNumber
              : visibleSnapshot.payer.name}
          </p>
        )}
      </div>
      <div className="cabinet-demo cabinet-mode">
        <div className="cabinet-demo-copy">
          <strong>
            {session
              ? role === 'employee'
                ? 'Учебная сессия · изменения сохраняются'
                : 'Учебная сессия · сохранённое состояние'
              : role === 'buyer'
                ? 'Просмотр этапов · без сохранения'
                : 'Создайте учебную сессию'}
          </strong>
          <p id="demo-description">
            {session
              ? 'Сессия действует до ' + expiry + ' (местное время).'
              : role === 'buyer'
                ? 'Просмотр не меняет сохранённые данные.'
                : 'Изменения будут видны покупателю в этом табе.'}
          </p>
        </div>
        {role === 'buyer' &&
          (session ? (
            <div className="cabinet-controls">
              <button
                type="button"
                className="cabinet-control"
                disabled={busy}
                onClick={refresh}
              >
                Обновить данные
              </button>
              <button type="button" className="cabinet-control" onClick={exit}>
                Выйти из сессии
              </button>
            </div>
          ) : (
            <div className="cabinet-select-wrap">
              <label htmlFor="demo-stage">Выберите этап</label>
              <select
                id="demo-stage"
                value={stage}
                aria-describedby="demo-description"
                onChange={(e) => {
                  const next = stageIds.find((id) => id === e.target.value);
                  if (next) choose(next);
                }}
              >
                {stageIds.map((id) => (
                  <option key={id} value={id}>
                    {stageLabels[id]}
                  </option>
                ))}
              </select>
            </div>
          ))}
      </div>
      <div
        role="status"
        className={busy || notice ? 'cabinet-live' : 'sr-only'}
        aria-atomic="true"
      >
        {busy
          ? notice || (session ? 'Обновляем данные…' : 'Загружаем заявку…')
          : notice ||
            (fresh && visibleSnapshot
              ? stageLabels[visibleSnapshot.stage] +
                '. Подобрано ' +
                visibleSnapshot.view.matched +
                ' из ' +
                visibleSnapshot.view.count +
                '.'
              : '')}
      </div>
      {role === 'employee' ? (
        <>
          {initialLoading ? (
            <p aria-busy="true">Восстанавливаем учебную сессию…</p>
          ) : session && !visibleSnapshot ? (
            <div role="alert" className="cabinet-error">
              {error || 'Состояние сессии пока не получено.'}
              <div className="cabinet-controls">
                <button
                  className="cabinet-control"
                  onClick={refresh}
                  disabled={busy}
                >
                  Повторить
                </button>
                <button
                  className="cabinet-control"
                  onClick={() => {
                    if (
                      window.confirm(
                        'Выйти из учебной сессии? Запись сохранится на сервере до истечения срока.',
                      )
                    )
                      exit();
                  }}
                >
                  Выйти из сессии
                </button>
              </div>
            </div>
          ) : (
            <EmployeePanel
              snapshot={visibleSnapshot}
              busy={busy}
              error={
                error ||
                (readOnly ? 'В этой сессии доступен только просмотр.' : null)
              }
              onCreate={create}
              onAdvance={next}
              onRefresh={refresh}
              onExit={exit}
            />
          )}
          {visibleSnapshot && !fresh && !busy && (
            <p className="cabinet-stale">
              Последнее полученное состояние. Обновите данные перед следующим
              действием.
            </p>
          )}
        </>
      ) : (
        <>
          {error && (
            <div className="cabinet-error" role="alert">
              {error}{' '}
              <button
                className="cabinet-control"
                type="button"
                disabled={busy}
                onClick={refresh}
              >
                Повторить
              </button>
            </div>
          )}
          {visibleSnapshot && (
            <div className="cabinet-content" aria-busy={busy}>
              {!fresh && (
                <p className="cabinet-stale">
                  Последнее полученное состояние — данные могут быть
                  устаревшими.
                </p>
              )}
              <div className="cabinet-overview">
                <StatusOverview snapshot={visibleSnapshot} />
                <InvoiceSummary
                  snapshot={visibleSnapshot}
                  disabled={!fresh || busy}
                  busy={downloadBusy}
                  error={downloadError}
                  onDownload={download}
                />
              </div>
              <StageTimeline
                snapshot={visibleSnapshot}
                open={timelineOpen}
                onToggle={() => setTimelineOpen((v) => !v)}
              />
              {visibleSnapshot.view.paymentStatus === 'paid' && (
                <p className="cabinet-stale">
                  Сроки по предложению; фактическая дата отгрузки не
                  моделируется.
                </p>
              )}
              <Positions items={visibleSnapshot.view.items} />
              <PayerDetails payer={visibleSnapshot.payer} />
            </div>
          )}
        </>
      )}
    </>
  );
}
