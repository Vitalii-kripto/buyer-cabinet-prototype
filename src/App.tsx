import { useEffect, useRef, useState } from 'react';
import { Package, ExternalLink } from 'lucide-react';
import {
  ApiError,
  startSelection,
  selectProduct,
  issueInvoice,
  issueSelectedInvoice,
  batchAction,
  downloadInvoice,
  getSession,
} from './api';
import type {
  Snapshot,
  SelectionInput,
  WarehouseId,
  BatchAction,
  Document,
  InvoiceSelectionItem,
} from './api';
import { documentParts, warehouseOccupied } from './types';
import {
  openWorkspace,
  rawWorkspace,
  readWorkspace,
  replaceWorkspace,
  resetWorkspace,
  workspaceKey,
  workspaceMatches,
  WorkspaceError,
} from './workspace';
import type { Workspace } from './workspace';
import StatusOverview from './components/StatusOverview';
import InvoiceSummary from './components/InvoiceSummary';
import PayerDetails from './components/PayerDetails';
import Positions from './components/Positions';
import EmployeePanel from './components/EmployeePanel';
import EventHistory from './components/EventHistory';
import {
  InvalidationQueue,
  publishRevision,
  subscribeRevision,
} from './revision-sync';
import type { RefreshTicket } from './revision-sync';

type Role = 'buyer' | 'employee';
const roleFromHash = (): Role =>
  location.hash === '#/employee' ? 'employee' : 'buyer';
const unavailable = (e: unknown) =>
  e instanceof ApiError &&
  (e.status === 401 ||
    (e.status === 404 &&
      !['ITEM_NOT_FOUND', 'DOCUMENT_NOT_FOUND', 'FEATURE_UNAVAILABLE'].includes(
        e.code,
      )));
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
  useEffect(() => {
    document.title =
      role === 'employee' ? 'Кабинет сотрудника' : 'Кабинет покупателя';
  }, [role]);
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
  async function reset(revision: number) {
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
      const next = await resetWorkspace(before.raw, revision);
      if (mounted.current && mine === generation.current) {
        if (workspaceMatches(next.raw)) adopt(next);
        else adopt(readWorkspace());
      }
    } catch (e) {
      if (mounted.current && mine === generation.current) {
        fail(e);
        setFailure({
          message:
            'Не удалось подтвердить начало новой обработки. Предыдущая заявка могла быть завершена на сервере. Проверьте её состояние перед повторным действием.',
          reopen: false,
          expected: before.raw,
        });
      }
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
      message:
        'Обработка этой заявки завершена или срок доступа истёк. Откройте новую заявку.',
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
  onReset: (revision: number) => Promise<void>;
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
  const [downloadBusy, setDownloadBusy] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [syncWarning, setSyncWarning] = useState(false);
  const queue = useRef(new InvalidationQueue());
  const readTicket = useRef<RefreshTicket | null>(null);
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
    setDownloadBusy(null);
  }
  function markStale(message: string) {
    staleRef.current = true;
    setFresh(false);
    setError(message);
    cancelDownload();
  }
  function announce(next: Snapshot) {
    if (valid())
      setSyncWarning(!publishRevision(credentials.sessionId, next.revision));
  }
  function accept(next: Snapshot) {
    const previous = snapshotRef.current;
    if (
      previous &&
      (next.sessionId !== previous.sessionId ||
        JSON.stringify(next.warehouses) !== JSON.stringify(previous.warehouses))
    )
      throw new ApiError(409, 'STALE_RESPONSE');
    if (
      previous &&
      (next.revision < previous.revision ||
        previous.history.some(
          (e, i) => JSON.stringify(e) !== JSON.stringify(next.history[i]),
        ) ||
        previous.movements.some(
          (m, i) => JSON.stringify(m) !== JSON.stringify(next.movements[i]),
        ) ||
        previous.documents.some((d) => {
          const n = next.documents.find((x) => x.documentId === d.documentId);
          return (
            !n ||
            n.sha256 !== d.sha256 ||
            n.number !== d.number ||
            n.filename !== d.filename ||
            n.issuedAt !== d.issuedAt ||
            n.revision !== d.revision ||
            n.warehouseId !== d.warehouseId ||
            n.totalKopecks !== d.totalKopecks ||
            JSON.stringify(n.lines) !== JSON.stringify(d.lines)
          );
        }))
    )
      throw new ApiError(409, 'STALE_RESPONSE');
    if (next.endedAt) {
      announce(next);
      expireRef.current();
      return;
    }
    if (
      previous &&
      (next.revision < previous.revision ||
        (next.revision === previous.revision &&
          JSON.stringify(next) !== JSON.stringify(previous)))
    )
      throw new ApiError(409, 'STALE_RESPONSE');
    if (!previous || next.revision !== previous.revision) {
      if (previous && previous.revision !== next.revision) cancelDownload();
      snapshotRef.current = next;
      setSnapshot(next);
      if (previous || next.revision > 0) announce(next);
      setNotice(
        next.view.statusLabel +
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
  // Only a lifecycle event, user recovery or revision hint schedules a GET.
  function refresh(explicit = false) {
    if (!valid()) return;
    queue.current.request();
    if (explicit) explicitRead.current = true;
    void drainRef.current();
  }
  const explicitRead = useRef(false);
  const drainRef = useRef<() => Promise<void>>(async () => {});
  function abortRead() {
    if (readTicket.current) queue.current.restore(readTicket.current);
    readTicket.current = null;
    readRef.current?.abort();
    readRef.current = null;
  }
  async function drain() {
    if (
      !valid() ||
      readRef.current ||
      writeRef.current ||
      downloadRef.current ||
      resetRef.current
    )
      return;
    const ticket = queue.current.take(snapshotRef.current?.revision ?? -1);
    if (!ticket) return;
    const explicit = explicitRead.current;
    explicitRead.current = false;
    const controller = new AbortController();
    readRef.current = controller;
    readTicket.current = ticket;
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
      if (
        unavailable(e) ||
        (e instanceof ApiError && e.code === 'WORKSPACE_ENDED')
      ) {
        expireRef.current();
        return;
      }
      markStale(
        'Не удалось обновить данные. Проверьте соединение и повторите.',
      );
    } finally {
      if (readRef.current === controller) {
        readRef.current = null;
        readTicket.current = null;
        if (valid()) {
          setBusy(false);
          void drainRef.current();
        }
      }
    }
  }
  const refreshRef = useRef(refresh);
  useEffect(() => {
    refreshRef.current = refresh;
    drainRef.current = drain;
  });
  useEffect(() => {
    active.current = true;
    const pending = queue.current;
    const cancel = () => {
      active.current = false;
      readRef.current?.abort();
      readRef.current = null;
      readTicket.current = null;
      writeRef.current?.abort();
      writeRef.current = null;
      downloadRef.current?.abort();
      downloadRef.current = null;
    };
    cancelActive.current = cancel;
    const visibleRefresh = () => {
      if (document.visibilityState === 'visible' && !readRef.current)
        refreshRef.current();
    };
    window.addEventListener('focus', visibleRefresh);
    document.addEventListener('visibilitychange', visibleRefresh);
    window.addEventListener('online', visibleRefresh);
    const unsubscribe = subscribeRevision(credentials.sessionId, (revision) => {
      if (!active.current || !workspaceMatches(raw)) return;
      if (pending.hint(revision, snapshotRef.current?.revision ?? -1))
        void drainRef.current();
    });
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
      unsubscribe();
      clearTimeout(expiryTimer);
    };
  }, [raw, role, credentials.expiresAt, credentials.sessionId, cancelActive]);
  // A concurrent reset can adopt a new identity before its lock wait has finished.
  // If the initial read was skipped while resetting, load the new order once the wait ends.
  useEffect(() => {
    if (!resetting) {
      if (!snapshotRef.current && !readRef.current) refreshRef.current(true);
      else void drainRef.current();
    }
  }, [resetting]);
  async function mutate(
    expectedRevision: number,
    perform: (before: Snapshot, signal: AbortSignal) => Promise<Snapshot>,
    verifyResult: (before: Snapshot, next: Snapshot) => boolean,
  ): Promise<boolean> {
    const before = snapshotRef.current;
    if (
      role !== 'employee' ||
      !before ||
      !valid() ||
      staleRef.current ||
      denied ||
      resetRef.current ||
      writeRef.current
    )
      return false;
    if (before.revision !== expectedRevision) {
      markStale(
        'Заявка изменилась. Обновите данные и проверьте черновик перед повторным сохранением.',
      );
      return false;
    }
    abortRead();
    cancelDownload();
    const controller = new AbortController();
    writeRef.current = controller;
    setBusy(true);
    setError(null);
    staleRef.current = true;
    setFresh(false);
    try {
      const result = await perform(before, controller.signal);
      if (controller.signal.aborted || !valid()) return false;
      if (result.endedAt || !verifyResult(before, result))
        throw new ApiError(502, 'INVALID_RESPONSE');
      accept(result);
      return true;
    } catch (e) {
      if (controller.signal.aborted || !valid()) return false;
      if (
        unavailable(e) ||
        (e instanceof ApiError && e.code === 'WORKSPACE_ENDED')
      ) {
        expireRef.current();
        return false;
      }
      if (e instanceof ApiError && e.status === 403) setDenied(true);
      if (e instanceof ApiError && e.status === 422) {
        // Provider explicitly rejected input; no optimistic update. Keep draft editable.
        staleRef.current = false;
        setFresh(true);
        setError(
          e.code === 'AMOUNT_LIMIT'
            ? 'Сумма превышает допустимый предел. Исправьте данные.'
            : e.code === 'UNSUPPORTED_TEXT'
              ? 'В тексте есть символы, недоступные для печати в счёте. Исправьте данные.'
              : 'Проверьте введённые данные. Изменения не сохранены.',
        );
      } else
        markStale(
          e instanceof ApiError && e.code === 'ITEM_NOT_FOUND'
            ? 'Позиция не найдена. Обновите данные, затем проверьте черновик.'
            : e instanceof ApiError && e.status === 409
              ? 'Состояние заявки изменилось или действие недоступно. Обновите данные перед следующим действием.'
              : 'Не удалось подтвердить изменение. Обновите данные, чтобы проверить результат.',
        );
      return false;
    } finally {
      if (writeRef.current === controller) {
        writeRef.current = null;
        if (valid()) {
          setBusy(false);
          void drainRef.current();
        }
      }
    }
  }
  function onSelect(
    productId: number,
    input: SelectionInput,
    revision: number,
  ) {
    return mutate(
      revision,
      (s, signal) =>
        selectProduct(
          credentials.sessionId,
          credentials.employeeToken,
          productId,
          input,
          s.revision,
          signal,
        ),
      (s, n) => {
        if (n.revision === s.revision)
          return JSON.stringify(s) === JSON.stringify(n);
        const event = n.history.at(-1),
          item = n.view.items.find((i) => i.id === productId);
        return (
          event?.type === 'selection_changed' &&
          event.details.productId === productId &&
          item?.targetQuantity === input.targetQuantity &&
          item.excluded === input.excluded &&
          item.allocations.every(
            (a) =>
              a.draft ===
              (input.allocations.find((x) => x.warehouseId === a.warehouseId)
                ?.quantity ?? 0),
          )
        );
      },
    );
  }
  function onStart() {
    const before = snapshotRef.current;
    if (!before || before.stage !== 'received') return;
    void mutate(
      before.revision,
      (s, signal) =>
        startSelection(
          credentials.sessionId,
          credentials.employeeToken,
          s.revision,
          signal,
        ),
      (_s, n) => n.history.at(-1)?.type === 'selection_started',
    );
  }
  function onIssue(warehouseId: WarehouseId) {
    const before = snapshotRef.current;
    if (
      !before ||
      before.stage === 'received' ||
      !before.view.items.some((i) =>
        i.allocations.some((a) => a.warehouseId === warehouseId && a.draft > 0),
      ) ||
      warehouseOccupied(before.documents, warehouseId) ||
      writeRef.current ||
      staleRef.current ||
      resetRef.current ||
      denied ||
      !valid()
    )
      return;
    const name = before.warehouses.find((w) => w.id === warehouseId)?.name;
    if (
      !window.confirm(
        'Выставить счёт по зарезервированным позициям: ' + name + '?',
      )
    )
      return;
    void mutate(
      before.revision,
      (s, signal) =>
        issueInvoice(
          credentials.sessionId,
          credentials.employeeToken,
          warehouseId,
          s.revision,
          signal,
        ),
      (_s, n) => {
        const e = n.history.at(-1);
        return (
          e?.type === 'invoice_issued' && e.details.warehouseId === warehouseId
        );
      },
    );
  }
  async function onIssueSelected(
    items: InvoiceSelectionItem[],
    expectedRevision: number,
  ): Promise<boolean> {
    const before = snapshotRef.current;
    if (
      !before ||
      !before.invoiceSelectionAvailable ||
      before.stage === 'received' ||
      !items.length ||
      items.length > 30 ||
      writeRef.current ||
      staleRef.current ||
      resetRef.current ||
      denied ||
      !valid()
    )
      return false;
    if (before.revision !== expectedRevision) {
      markStale(
        'Заявка изменилась. Проверьте состав счёта после обновления данных.',
      );
      return false;
    }
    const keys = new Set(items.map((i) => i.productId + ':' + i.warehouseId));
    if (
      keys.size !== items.length ||
      items.some(
        (k) =>
          warehouseOccupied(before.documents, k.warehouseId) ||
          !before.view.items
            .find((i) => i.id === k.productId)
            ?.allocations.some(
              (a) => a.warehouseId === k.warehouseId && a.draft > 0,
            ),
      )
    )
      return false;
    if (!window.confirm('Выставить один учебный счёт на выбранные позиции?'))
      return false;
    return mutate(
      expectedRevision,
      (s, signal) =>
        issueSelectedInvoice(
          credentials.sessionId,
          credentials.employeeToken,
          items,
          s.revision,
          signal,
        ),
      (s, n) => {
        const e = n.history.at(-1);
        if (e?.type !== 'selected_invoice_issued') return false;
        const d = n.documents.find(
          (d) => d.documentId === e.details.documentId,
        );
        return (
          !!d &&
          d.warehouseId === null &&
          d.lines.length === keys.size &&
          d.lines.every(
            (l) =>
              keys.has(l.id + ':' + l.warehouseId) &&
              l.quantity ===
                s.view.items
                  .find((i) => i.id === l.id)
                  ?.allocations.find((a) => a.warehouseId === l.warehouseId)
                  ?.draft,
          ) &&
          s.view.items.every((i) =>
            i.allocations.every(
              (a) =>
                n.view.items
                  .find((j) => j.id === i.id)
                  ?.allocations.find((b) => b.warehouseId === a.warehouseId)
                  ?.draft ===
                (keys.has(i.id + ':' + a.warehouseId) ? 0 : a.draft),
            ),
          )
        );
      },
    );
  }
  function onBatchAction(
    documentId: string,
    action: BatchAction,
    warehouseId?: WarehouseId,
  ) {
    const before = snapshotRef.current,
      d = before?.documents.find((x) => x.documentId === documentId);
    const expected = {
      pay: 'invoiced',
      prepare: 'paid',
      ship: 'preparing',
      cancel: 'invoiced',
    } as const;
    const destination = {
      pay: 'paid',
      prepare: 'preparing',
      ship: 'shipped',
      cancel: 'cancelled',
    } as const;
    if (
      !before ||
      !d ||
      writeRef.current ||
      staleRef.current ||
      resetRef.current ||
      denied ||
      !valid()
    )
      return;
    const selected = d.warehouseId === null,
      perPart = selected && (action === 'prepare' || action === 'ship');
    if (
      perPart
        ? !warehouseId ||
          !documentParts(d).some(
            (p) =>
              p.warehouseId === warehouseId && p.stage === expected[action],
          )
        : warehouseId !== undefined || d.stage !== expected[action]
    )
      return;
    const message = {
      pay: 'Подтвердить оплату всего счёта? Реальный платёж не выполняется.',
      prepare: null,
      ship: 'Подтвердить отгрузку партии? Реальная отгрузка не выполняется.',
      cancel: 'Отозвать весь неоплаченный счёт? Его резервы будут освобождены.',
    }[action];
    if (message && !window.confirm(message)) return;
    void mutate(
      before.revision,
      (s, signal) =>
        batchAction(
          credentials.sessionId,
          credentials.employeeToken,
          documentId,
          action,
          s.revision,
          message !== null,
          signal,
          warehouseId,
        ),
      (_s, n) => {
        const result = n.documents.find((x) => x.documentId === documentId),
          e = n.history.at(-1);
        const types = {
          pay: 'payment_recorded',
          prepare: 'preparation_started',
          ship: 'shipment_recorded',
          cancel: 'invoice_cancelled',
        };
        return (
          !!result &&
          e?.type === (selected ? 'selected_' : '') + types[action] &&
          'documentId' in e.details &&
          e.details.documentId === documentId &&
          (perPart
            ? documentParts(result).some(
                (p) =>
                  p.warehouseId === warehouseId &&
                  p.stage === destination[action],
              )
            : result.stage === destination[action])
        );
      },
    );
  }
  async function download(invoice: Document) {
    const before = snapshotRef.current;
    if (
      !before ||
      !valid() ||
      staleRef.current ||
      downloadRef.current ||
      writeRef.current ||
      resetRef.current ||
      !before.documents.some(
        (d) => d.documentId === invoice.documentId && d.stage !== 'cancelled',
      )
    )
      return;
    abortRead();
    const controller = new AbortController();
    downloadRef.current = controller;
    setDownloadBusy(invoice.documentId);
    setDownloadError(null);
    try {
      await downloadInvoice(
        before,
        invoice,
        role === 'buyer' ? credentials.readerToken : credentials.employeeToken,
        controller.signal,
        () =>
          valid() &&
          !staleRef.current &&
          !resetRef.current &&
          snapshotRef.current?.revision === before.revision &&
          snapshotRef.current?.documents.some(
            (d) =>
              d.documentId === invoice.documentId &&
              d.sha256 === invoice.sha256 &&
              d.stage !== 'cancelled',
          ) === true,
      );
      if (!controller.signal.aborted && valid())
        setNotice('Файл передан браузеру.');
    } catch (e) {
      if (controller.signal.aborted || !valid()) return;
      if (
        unavailable(e) ||
        (e instanceof ApiError && e.code === 'WORKSPACE_ENDED')
      ) {
        expireRef.current();
        return;
      }
      if (e instanceof ApiError && e.status === 409)
        markStale('Счёт сейчас недоступен. Обновите данные.');
      setDownloadError('Не удалось скачать счёт. Повторите попытку.');
    } finally {
      if (downloadRef.current === controller) {
        downloadRef.current = null;
        if (valid()) setDownloadBusy(null);
      }
      if (valid()) void drainRef.current();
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
  const invoicePanel = (
    <InvoiceSummary
      snapshot={snapshot}
      disabled={!fresh || busy || resetting}
      busy={downloadBusy}
      error={downloadError}
      onDownload={(invoice) => void download(invoice)}
    />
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
      {syncWarning && (
        <p role="status" className="cabinet-error">
          Не удалось уведомить другие вкладки. Данные обновятся при возвращении
          во вкладку или восстановлении связи.
        </p>
      )}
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
            onStart={onStart}
            onRefresh={() => {
              onDismissResetError();
              void refresh(true);
            }}
            onReset={() => {
              if (
                !writeRef.current &&
                !resetRef.current &&
                !staleRef.current &&
                valid()
              ) {
                cancelDownload();
                resetRef.current = true;
                void onReset(snapshot.revision).finally(() => {
                  resetRef.current = false;
                  if (valid()) void drainRef.current();
                });
              }
            }}
            onSelect={onSelect}
            onIssue={onIssue}
            onIssueSelected={onIssueSelected}
            onBatchAction={onBatchAction}
            downloadBusy={downloadBusy}
            downloadError={downloadError}
            downloadDisabled={!fresh || busy || resetting}
            onDownload={(invoice) => void download(invoice)}
          />
          <PayerDetails payer={snapshot.payer} />
          <EventHistory snapshot={snapshot} employee />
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
            <div className="cabinet-overview buyer-overview">
              <StatusOverview snapshot={snapshot} />
              {invoicePanel}
            </div>
            <Positions
              items={snapshot.view.items}
              warehouses={snapshot.warehouses}
              documents={snapshot.documents}
            />
            <PayerDetails payer={snapshot.payer} />
            <EventHistory snapshot={snapshot} />
          </div>
        </>
      )}
    </>
  );
}
