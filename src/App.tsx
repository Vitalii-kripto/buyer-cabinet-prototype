import { useEffect, useRef, useState } from 'react';
import { Package, ExternalLink } from 'lucide-react';
import { ApiError, advance, downloadInvoice, getSession } from './api';
import type { Snapshot } from './api';
import { stageIds, stageLabels } from './types';
import {
  openWorkspace,
  rawWorkspace,
  readWorkspace,
  replaceWorkspace,
  workspaceKey,
  workspaceMatches,
  WorkspaceError,
} from './workspace';
import type { Workspace } from './workspace';
import StatusOverview, { StageTimeline } from './components/StatusOverview';
import InvoiceSummary from './components/InvoiceSummary';
import PayerDetails from './components/PayerDetails';
import Positions from './components/Positions';
import EmployeePanel from './components/EmployeePanel';

type Role = 'buyer' | 'employee';
const roleFromHash = (): Role =>
  location.hash === '#/employee' ? 'employee' : 'buyer';
const unavailable = (e: unknown) =>
  e instanceof ApiError && (e.status === 401 || e.status === 404);
const workspaceMessage = (e: unknown) =>
  e instanceof WorkspaceError
    ? e.kind === 'unsupported'
      ? 'Не удалось открыть заявку: браузер не предоставил доступ к общему хранилищу или блокировке. Проверьте настройки браузера и повторите.'
      : e.kind === 'invalid' || e.kind === 'expired'
        ? 'Доступ к сохранённой заявке недоступен. Откройте заявку заново.'
        : e.kind === 'changed'
          ? 'Заявка изменилась в другой вкладке. Повторите открытие.'
          : 'Не удалось подтвердить открытие заявки. Повторная попытка может создать новую отдельную запись.'
    : 'Не удалось открыть заявку. Проверьте соединение и повторите.';
type OpenError = { message: string; reopen: boolean; expected: string | null };
function errorState(e: unknown): OpenError {
  let expected: string | null = null;
  try {
    expected = rawWorkspace();
  } catch {
    /* unavailable storage */
  }
  return {
    message: workspaceMessage(e),
    reopen:
      e instanceof WorkspaceError &&
      (e.kind === 'invalid' || e.kind === 'expired'),
    expected,
  };
}
export default function App() {
  const [role, setRole] = useState<Role>(roleFromHash);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [failure, setFailure] = useState<OpenError | null>(null);
  const [opening, setOpening] = useState(true);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const current = useRef<Workspace | null>(null);
  const generation = useRef(0);
  const operation = useRef(false);
  const cancelActive = useRef<(() => void) | null>(null);
  const mounted = useRef(false);

  function adopt(next: Workspace) {
    if (!workspaceMatches(next.raw)) return;
    if (current.current?.raw !== next.raw) {
      cancelActive.current?.();
      current.current = next;
      setWorkspace(next);
    }
    setFailure(null);
    setResetError(null);
    setOpening(false);
  }
  function fail(e: unknown) {
    cancelActive.current?.();
    current.current = null;
    setWorkspace(null);
    setFailure(errorState(e));
    setOpening(false);
  }
  // A storage notification is only an invalidation: reread actual storage, never use event.newValue as state.
  useEffect(() => {
    mounted.current = true;
    const mine = ++generation.current;
    const sync = () => {
      try {
        const next = readWorkspace();
        if (current.current?.raw === next.raw) return;
        generation.current++;
        adopt(next);
      } catch (e) {
        generation.current++;
        fail(e);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === workspaceKey || e.key === null) sync();
    };
    const onHash = () => setRole(roleFromHash());
    window.addEventListener('storage', onStorage);
    window.addEventListener('hashchange', onHash);
    void openWorkspace()
      .then((next) => {
        if (mounted.current && generation.current === mine) {
          if (workspaceMatches(next.raw)) adopt(next);
          else sync();
        }
      })
      .catch((e) => {
        if (mounted.current && generation.current === mine) fail(e);
      });
    return () => {
      mounted.current = false;
      // Invalidate the latest operation and cancel the currently mounted order.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      // eslint-disable-next-line react-hooks/exhaustive-deps
      cancelActive.current?.();
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);
  async function retry(reopen: boolean) {
    if (operation.current) return;
    const expected = failure?.expected ?? null;
    operation.current = true;
    const mine = ++generation.current;
    setOpening(true);
    setFailure(null);
    try {
      const next = await (reopen
        ? replaceWorkspace(expected, 'matching')
        : openWorkspace());
      if (mounted.current && mine === generation.current) {
        if (workspaceMatches(next.raw)) adopt(next);
        else adopt(readWorkspace());
      }
    } catch (e) {
      if (mounted.current && mine === generation.current) fail(e);
    } finally {
      operation.current = false;
    }
  }
  async function reset() {
    const before = current.current;
    if (role !== 'employee' || !before || operation.current) return;
    // Capture the exact identity before confirmation; competing reset calls compare it under the lock.
    if (
      !window.confirm(
        'Начать обработку заново? Откроется новая запись с этапом «Заявка получена» в обеих вкладках. Предыдущая запись сохранится.',
      )
    )
      return;
    operation.current = true;
    setResetting(true);
    setResetError(null);
    const mine = ++generation.current;
    try {
      const next = await replaceWorkspace(before.raw, 'received');
      if (mounted.current && mine === generation.current) {
        if (workspaceMatches(next.raw)) adopt(next);
        else adopt(readWorkspace());
      }
    } catch (e) {
      if (mounted.current && mine === generation.current)
        setResetError(workspaceMessage(e) + ' Предыдущая заявка сохранена.');
    } finally {
      operation.current = false;
      if (mounted.current) setResetting(false);
    }
  }
  function expired(raw: string) {
    if (current.current?.raw !== raw || !workspaceMatches(raw)) return;
    generation.current++;
    cancelActive.current?.();
    current.current = null;
    setWorkspace(null);
    setOpening(false);
    setFailure({
      message: 'Доступ к заявке недоступен или истёк. Откройте заявку заново.',
      reopen: true,
      expected: raw,
    });
  }
  return (
    <>
      <header className="cabinet-header">
        <div className="cabinet-header-inner">
          <div className="cabinet-brand">
            <span className="cabinet-brand-icon">
              <Package size={20} aria-hidden="true" />
            </span>
            <span>
              {role === 'buyer' ? 'Кабинет покупателя' : 'Кабинет сотрудника'}
            </span>
          </div>
          <a
            className="cabinet-role-link"
            href={role === 'buyer' ? '#/employee' : '#/'}
            target="_blank"
            rel="noopener"
            aria-label={
              role === 'buyer'
                ? 'Кабинет сотрудника (новая вкладка)'
                : 'Кабинет покупателя (новая вкладка)'
            }
          >
            {role === 'buyer' ? 'Кабинет сотрудника' : 'Кабинет покупателя'}{' '}
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        </div>
      </header>
      <main className="cabinet-main">
        {workspace ? (
          <OrderWorkspace
            key={workspace.credentials.sessionId + ':' + role}
            workspace={workspace}
            role={role}
            resetting={resetting}
            resetError={resetError}
            onReset={reset}
            onDismissResetError={() => setResetError(null)}
            onExpire={() => expired(workspace.raw)}
            cancelActive={cancelActive}
          />
        ) : (
          <>
            <h1 className="cabinet-page-title">
              {role === 'buyer' ? 'Кабинет покупателя' : 'Кабинет сотрудника'}
            </h1>
            {opening ? (
              <p role="status" aria-busy="true">
                Загружаем заявку…
              </p>
            ) : (
              failure && (
                <div className="cabinet-error" role="alert">
                  <p>{failure.message}</p>
                  <button
                    type="button"
                    className="cabinet-control"
                    onClick={() => void retry(failure.reopen)}
                  >
                    {failure.reopen ? 'Открыть заявку заново' : 'Повторить'}
                  </button>
                </div>
              )
            )}
          </>
        )}
        <footer className="cabinet-footer">
          Действия не инициируют реальные платежи и отгрузки.
        </footer>
      </main>
    </>
  );
}

type Props = {
  workspace: Workspace;
  role: Role;
  resetting: boolean;
  resetError: string | null;
  onReset: () => void;
  onDismissResetError: () => void;
  onExpire: () => void;
  cancelActive: React.RefObject<(() => void) | null>;
};
function OrderWorkspace({
  workspace,
  role,
  resetting,
  resetError,
  onReset,
  onDismissResetError,
  onExpire,
  cancelActive,
}: Props) {
  const { raw, credentials } = workspace;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [fresh, setFresh] = useState(false);
  const [denied, setDenied] = useState(false);
  const [notice, setNotice] = useState('');
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const snapshotRef = useRef<Snapshot | null>(null);
  const readRef = useRef<AbortController | null>(null);
  const writeRef = useRef<AbortController | null>(null);
  const downloadRef = useRef<AbortController | null>(null);
  const active = useRef(false);
  const resetRef = useRef(resetting);
  const expireRef = useRef(onExpire);
  const staleRef = useRef(true);
  useEffect(() => {
    expireRef.current = onExpire;
  }, [onExpire]);
  useEffect(() => {
    resetRef.current = resetting;
  }, [resetting]);
  const valid = () => active.current && workspaceMatches(raw);
  function cancelDownload() {
    downloadRef.current?.abort();
    downloadRef.current = null;
    setDownloadBusy(false);
  }
  function markStale(message: string) {
    staleRef.current = true;
    setFresh(false);
    setError(message);
    cancelDownload();
  }
  function accept(next: Snapshot) {
    const previous = snapshotRef.current;
    if (
      previous &&
      (next.revision < previous.revision ||
        (next.revision === previous.revision && next.stage !== previous.stage))
    )
      throw new ApiError(409, 'STALE_RESPONSE');
    if (!previous || next.revision !== previous.revision) {
      snapshotRef.current = next;
      setSnapshot(next);
      setNotice(
        stageLabels[next.stage] +
          '. Подобрано ' +
          next.view.matched +
          ' из ' +
          next.view.count +
          '.',
      );
    }
    staleRef.current = false;
    setFresh(true);
    setError(null);
  }
  // A routine poll does not invalidate confirmed content while in flight; failure does.
  async function refresh(explicit = false) {
    if (!valid() || readRef.current || writeRef.current || resetRef.current)
      return;
    const controller = new AbortController();
    readRef.current = controller;
    if (explicit || !snapshotRef.current) {
      setBusy(true);
      staleRef.current = true;
      setFresh(false);
      cancelDownload();
    }
    try {
      const next = await getSession(
        credentials.sessionId,
        role === 'buyer' ? credentials.readerToken : credentials.employeeToken,
        controller.signal,
      );
      if (!controller.signal.aborted && valid()) accept(next);
    } catch (e) {
      if (controller.signal.aborted || !valid()) return;
      if (unavailable(e)) {
        expireRef.current();
        return;
      }
      markStale(
        'Не удалось обновить данные. Проверьте соединение и повторите.',
      );
    } finally {
      if (readRef.current === controller) {
        readRef.current = null;
        if (valid()) setBusy(false);
      }
    }
  }
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
  });
  useEffect(() => {
    active.current = true;
    const cancel = () => {
      active.current = false;
      readRef.current?.abort();
      readRef.current = null;
      writeRef.current?.abort();
      writeRef.current = null;
      downloadRef.current?.abort();
      downloadRef.current = null;
    };
    cancelActive.current = cancel;
    const visibleRefresh = () => {
      if (document.visibilityState === 'visible') void refreshRef.current();
    };
    window.addEventListener('focus', visibleRefresh);
    document.addEventListener('visibilitychange', visibleRefresh);
    window.addEventListener('online', visibleRefresh);
    const interval =
      role === 'buyer' ? setInterval(visibleRefresh, 5000) : null;
    const expiryTimer = setTimeout(
      () => {
        if (active.current && workspaceMatches(raw)) expireRef.current();
      },
      Math.max(0, Date.parse(credentials.expiresAt) - Date.now()),
    );
    void refreshRef.current(true);
    return () => {
      cancel();
      if (cancelActive.current === cancel) cancelActive.current = null;
      window.removeEventListener('focus', visibleRefresh);
      document.removeEventListener('visibilitychange', visibleRefresh);
      window.removeEventListener('online', visibleRefresh);
      if (interval !== null) clearInterval(interval);
      clearTimeout(expiryTimer);
    };
  }, [raw, role, credentials.expiresAt, cancelActive]);
  // A concurrent reset can adopt a new identity before its lock wait has finished.
  // If the initial read was skipped while resetting, load the new order once the wait ends.
  useEffect(() => {
    if (!resetting && !snapshotRef.current) void refreshRef.current(true);
  }, [resetting]);
  async function next() {
    const before = snapshotRef.current;
    if (
      role !== 'employee' ||
      !before ||
      !valid() ||
      staleRef.current ||
      denied ||
      resetRef.current ||
      writeRef.current ||
      before.stage === 'shipped'
    )
      return;
    readRef.current?.abort();
    readRef.current = null;
    const controller = new AbortController();
    writeRef.current = controller;
    setBusy(true);
    setError(null);
    staleRef.current = true;
    setFresh(false);
    try {
      const result = await advance(
        credentials.sessionId,
        credentials.employeeToken,
        before.revision,
        controller.signal,
      );
      if (controller.signal.aborted || !valid()) return;
      if (stageIds.indexOf(result.stage) !== stageIds.indexOf(before.stage) + 1)
        throw new ApiError(502, 'INVALID_RESPONSE');
      accept(result);
    } catch (e) {
      if (controller.signal.aborted || !valid()) return;
      if (unavailable(e)) {
        expireRef.current();
        return;
      }
      if (e instanceof ApiError && e.status === 403) setDenied(true);
      markStale(
        e instanceof ApiError && e.status === 409
          ? 'Состояние заявки изменилось. Обновите данные перед следующим действием.'
          : 'Не удалось подтвердить изменение. Обновите данные, чтобы проверить результат.',
      );
    } finally {
      if (writeRef.current === controller) {
        writeRef.current = null;
        if (valid()) setBusy(false);
      }
    }
  }
  async function download() {
    const before = snapshotRef.current;
    if (
      role !== 'buyer' ||
      !before ||
      !valid() ||
      staleRef.current ||
      downloadRef.current ||
      !before.view.invoiceAvailable
    )
      return;
    const controller = new AbortController();
    downloadRef.current = controller;
    setDownloadBusy(true);
    setDownloadError(null);
    try {
      await downloadInvoice(
        before,
        credentials.readerToken,
        controller.signal,
        () => valid() && !staleRef.current,
      );
      if (!controller.signal.aborted && valid())
        setNotice('Файл передан браузеру.');
    } catch (e) {
      if (controller.signal.aborted || !valid()) return;
      if (unavailable(e)) {
        expireRef.current();
        return;
      }
      if (e instanceof ApiError && e.status === 409)
        markStale('Счёт сейчас недоступен. Обновите данные.');
      setDownloadError('Не удалось скачать счёт. Повторите попытку.');
    } finally {
      if (downloadRef.current === controller) {
        downloadRef.current = null;
        if (valid()) setDownloadBusy(false);
      }
    }
  }
  if (!snapshot)
    return (
      <>
        <h1 className="cabinet-page-title">
          {role === 'buyer' ? 'Кабинет покупателя' : 'Кабинет сотрудника'}
        </h1>
        {error ? (
          <div role="alert" className="cabinet-error">
            <p>{error}</p>
            <button
              type="button"
              className="cabinet-control"
              disabled={busy}
              onClick={() => void refresh(true)}
            >
              Повторить
            </button>
          </div>
        ) : (
          <p role="status" aria-busy="true">
            Загружаем заявку…
          </p>
        )}
      </>
    );
  return (
    <>
      <div className="cabinet-heading">
        <h1>Заявка № {snapshot.orderNumber}</h1>
        <p>{snapshot.payer.name}</p>
      </div>
      <p className="sr-only" role="status" aria-atomic="true">
        {notice}
      </p>
      {role === 'employee' ? (
        <>
          {resetError && (
            <p className="cabinet-error" role="alert">
              {resetError}
            </p>
          )}
          <EmployeePanel
            snapshot={snapshot}
            busy={busy || resetting}
            error={error || (denied ? 'Доступен только просмотр.' : null)}
            onAdvance={() => void next()}
            onRefresh={() => {
              onDismissResetError();
              void refresh(true);
            }}
            onReset={onReset}
          />
        </>
      ) : (
        <>
          {error && (
            <div className="cabinet-error" role="alert">
              <p>{error} Показаны последние полученные данные.</p>
              <button
                type="button"
                className="cabinet-control"
                disabled={busy}
                onClick={() => void refresh(true)}
              >
                Повторить
              </button>
            </div>
          )}
          <div className="cabinet-content">
            <div className="cabinet-overview">
              <StatusOverview snapshot={snapshot} />
              <InvoiceSummary
                snapshot={snapshot}
                disabled={!fresh || busy}
                busy={downloadBusy}
                error={downloadError}
                onDownload={() => void download()}
              />
            </div>
            <StageTimeline
              snapshot={snapshot}
              open={timelineOpen}
              onToggle={() => setTimelineOpen((v) => !v)}
            />
            {snapshot.view.paymentStatus === 'paid' && (
              <p className="cabinet-stale">
                Указаны сроки по первоначальному предложению.
              </p>
            )}
            <Positions items={snapshot.view.items} />
            <PayerDetails payer={snapshot.payer} />
          </div>
        </>
      )}
    </>
  );
}
