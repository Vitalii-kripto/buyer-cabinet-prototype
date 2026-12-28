import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type { Snapshot } from '../api';
import { moneyText } from '../order-format';
import { invoiceRows, invoiceSelection } from './invoice-selection';
import type { InvoiceKey, InvoiceRow } from './invoice-selection';

export type InvoiceDraft = {
  sessionId: string;
  revision: number;
  groups: Snapshot['warehouses'];
  rows: InvoiceRow[];
};
type Props = {
  draft: InvoiceDraft;
  snapshot: Snapshot;
  busy: boolean;
  error: string | null;
  onIssueSelected: (
    items: InvoiceKey[],
    expectedRevision: number,
  ) => Promise<boolean>;
  onClose: () => void;
  onRefresh: () => void;
};
export function captureInvoiceDraft(snapshot: Snapshot): InvoiceDraft {
  return {
    sessionId: snapshot.sessionId,
    revision: snapshot.revision,
    groups: snapshot.warehouses,
    rows: invoiceRows(snapshot),
  };
}
export default function InvoiceEditor({
  draft,
  snapshot,
  busy,
  error,
  onIssueSelected,
  onClose,
  onRefresh,
}: Props) {
  const [keys, setKeys] = useState(
    () => new Set(draft.rows.filter((r) => !r.reason).map((r) => r.key)),
  );
  const [submitting, setSubmitting] = useState(false),
    [localError, setLocalError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null),
    heading = useRef<HTMLHeadingElement>(null),
    inFlight = useRef(false);
  const locked = busy || submitting;
  const stale =
    snapshot.sessionId !== draft.sessionId ||
    snapshot.revision !== draft.revision ||
    snapshot.endedAt !== null ||
    snapshot.invoiceSelectionAvailable !== true;
  const result = invoiceSelection(draft.rows, keys);
  const eligible = draft.rows.filter((r) => !r.reason);
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    heading.current?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, []);
  function toggle(rows: readonly InvoiceRow[], checked: boolean) {
    setKeys((prev) => {
      const next = new Set(prev);
      for (const r of rows) {
        if (r.reason) continue;
        if (checked) next.add(r.key);
        else next.delete(r.key);
      }
      return next;
    });
    setLocalError(null);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (locked || stale || error || inFlight.current || !result.valid) return;
    inFlight.current = true;
    setSubmitting(true);
    setLocalError(null);
    try {
      const ok = await onIssueSelected(result.items, draft.revision);
      if (ok) onClose();
      else
        setLocalError(
          'Счёт не подтверждён. Выбор сохранён; проверьте состояние заявки.',
        );
    } catch {
      setLocalError(
        'Счёт не подтверждён. Выбор сохранён; проверьте состояние заявки.',
      );
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="employee-editor employee-invoice-editor"
      aria-labelledby="invoice-editor-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onClose();
      }}
    >
      <form className="employee-editor-form" onSubmit={(e) => void save(e)}>
        <header className="employee-reserve-heading">
          <h2 id="invoice-editor-title" ref={heading} tabIndex={-1}>
            Сформировать счёт
          </h2>
          <p className="employee-muted">
            Выберите зарезервированные строки. Один счёт и одна оплата; отгрузки
            по складам — отдельно. Для изменения количества сначала измените
            резерв.
          </p>
        </header>
        <div className="employee-invoice-toolbar">
          <button
            type="button"
            className="employee-button employee-secondary"
            disabled={locked || stale || !eligible.length}
            onClick={() => toggle(eligible, true)}
          >
            Выбрать все
          </button>
          <button
            type="button"
            className="employee-button employee-secondary"
            disabled={locked || stale || keys.size === 0}
            onClick={() => toggle(eligible, false)}
          >
            Очистить выбор
          </button>
        </div>
        <fieldset
          className="employee-invoice-groups"
          disabled={locked || stale}
        >
          <legend className="employee-muted">Товары по складам</legend>
          {draft.groups.map((w) => {
            const rows = draft.rows.filter((r) => r.warehouseId === w.id),
              available = rows.filter((r) => !r.reason);
            const chosen = rows.filter((r) => keys.has(r.key) && !r.reason),
              total = chosen.reduce((s, r) => s + (r.total ?? 0), 0);
            return (
              <section
                key={w.id}
                className="employee-invoice-group"
                data-invoice-group={w.id}
              >
                <label className="employee-invoice-group-heading">
                  <input
                    type="checkbox"
                    aria-label={'Выбрать все — ' + w.name}
                    checked={
                      available.length > 0 &&
                      available.every((r) => keys.has(r.key))
                    }
                    ref={(el) => {
                      if (el)
                        el.indeterminate =
                          available.some((r) => keys.has(r.key)) &&
                          !available.every((r) => keys.has(r.key));
                    }}
                    disabled={!available.length}
                    onChange={(e) => toggle(available, e.target.checked)}
                  />
                  <strong>{w.name}</strong>
                  <span className="employee-invoice-group-total">
                    {moneyText(total)}
                  </span>
                </label>
                {!rows.length && (
                  <p className="employee-muted">Нет резерва до счёта.</p>
                )}
                {rows.map((r) => (
                  <label
                    key={r.key}
                    className={
                      'employee-invoice-row' +
                      (r.reason ? ' employee-invoice-unavailable' : '')
                    }
                    data-invoice-row={r.key}
                  >
                    <input
                      type="checkbox"
                      aria-label={'Позиция ' + r.productId + ' — ' + w.name}
                      checked={keys.has(r.key)}
                      disabled={!!r.reason}
                      onChange={(e) => toggle([r], e.target.checked)}
                    />
                    <span className="employee-invoice-row-info">
                      <strong>
                        № {r.productId} · {r.name}
                      </strong>
                      <span className="employee-muted">
                        Артикул: {r.sku} · {r.quantity} {r.unit} ×{' '}
                        {r.price === null ? '—' : moneyText(r.price)}
                      </span>
                      <span className="employee-muted">{r.term}</span>
                      {r.reason && (
                        <span className="employee-choice-note">{r.reason}</span>
                      )}
                    </span>
                    <strong className="employee-invoice-line-total">
                      {r.total === null ? '—' : moneyText(r.total)}
                    </strong>
                  </label>
                ))}
              </section>
            );
          })}
        </fieldset>
        {stale && (
          <p role="alert" className="employee-warning">
            Заявка изменилась после открытия формы. Выбор сохранён, выставление
            заблокировано. Закройте и откройте форму заново.
          </p>
        )}
        {(localError || error) && (
          <p role="alert" className="employee-error">
            {error ?? localError}
          </p>
        )}
        <div className="employee-invoice-footer">
          <div className="employee-invoice-total" aria-live="polite">
            <span>
              Выбрано строк: {result.selected.length} · Складов:{' '}
              {new Set(result.items.map((i) => i.warehouseId)).size}
            </span>
            <strong>Сумма счёта: {moneyText(result.total)}</strong>
          </div>
          <div className="employee-actions">
            <button
              type="button"
              className="employee-button employee-secondary"
              disabled={locked}
              onClick={onClose}
            >
              Отмена
            </button>
            <button
              type="submit"
              className="employee-button employee-primary"
              disabled={locked || stale || !!error || !result.valid}
            >
              {locked ? 'Формируем…' : 'Выставить выбранный счёт'}
            </button>
            {error && (
              <button
                type="button"
                className="employee-button employee-secondary"
                disabled={locked}
                onClick={onRefresh}
              >
                Обновить данные
              </button>
            )}
          </div>
        </div>
      </form>
    </dialog>
  );
}
