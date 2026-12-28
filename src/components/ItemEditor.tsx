import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  Item,
  Product,
  Snapshot,
  SelectionInput,
  WarehouseId,
} from '../api';
import { moneyText } from '../order-format';
import { offerEta, allocationTerms } from '../delivery-terms';
import {
  capacity,
  availableWarehouses,
  splitAvailable as canSplit,
  chooseWarehouse,
  initialSelection,
  outstanding,
  parseQuantity,
  validateSelection,
} from './employee-selection';
import type { WarehouseChoice } from './employee-selection';

export type EditDraft = {
  sessionId: string;
  revision: number;
  item: Item;
  product: Product;
  received: boolean;
};
type Props = {
  draft: EditDraft;
  snapshot: Snapshot;
  busy: boolean;
  error: string | null;
  onSelect: (
    productId: number,
    input: SelectionInput,
    revision: number,
  ) => Promise<boolean>;
  onRefresh: () => void;
  onClose: () => void;
};

export default function ItemEditor({
  draft,
  snapshot,
  busy,
  error,
  onSelect,
  onRefresh,
  onClose,
}: Props) {
  const { item, product, received } = draft;
  const [fields, setFields] = useState(() => initialSelection(item));
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false),
    dialog = useRef<HTMLDialogElement>(null),
    first = useRef<HTMLInputElement>(null);
  const locked = busy || submitting;
  const stale =
    snapshot.sessionId !== draft.sessionId ||
    snapshot.revision !== draft.revision ||
    snapshot.endedAt !== null;
  const originalDraft = item.allocations.reduce((sum, a) => sum + a.draft, 0);
  const remaining = outstanding(item, fields.target);
  const releasing =
    originalDraft > 0 &&
    item.allocations.every(
      (a) => parseQuantity(fields.quantities[a.warehouseId] ?? '') === 0,
    );
  const result = validateSelection(
    item,
    releasing ? { ...fields, target: String(item.targetQuantity) } : fields,
  );
  const quantity =
    result.input?.allocations.reduce((sum, a) => sum + a.quantity, 0) ?? null;
  const amount = quantity === null ? null : quantity * product.unitPriceKopecks;
  const targetChanged = parseQuantity(fields.target) !== item.targetQuantity;
  const zero = quantity === 0;
  const cta = zero
    ? originalDraft > 0
      ? 'Подтвердить снятие резерва'
      : 'Сохранить количество'
    : 'Зарезервировать';
  const showSubmit = !zero || originalDraft > 0 || targetChanged;
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    first.current?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, []);
  function change(key: 'target' | WarehouseId, value: string) {
    setFields((prev) =>
      key === 'target'
        ? { ...prev, target: value }
        : { ...prev, quantities: { ...prev.quantities, [key]: value } },
    );
    setLocalError(null);
  }
  function choose(choice: WarehouseChoice) {
    setFields((prev) => chooseWarehouse(item, prev, choice));
    setLocalError(null);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (locked || stale || error || inFlight.current || !showSubmit) return;
    if (!result.input) {
      setLocalError(result.error);
      return;
    }
    if (amount === null || !Number.isSafeInteger(amount)) {
      setLocalError('Стоимость резерва превышает допустимый предел.');
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setLocalError(null);
    let ok = false;
    try {
      ok = await onSelect(product.id, result.input, draft.revision);
    } catch {
      ok = false;
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
    if (ok) onClose();
    else
      setLocalError(
        'Изменение не подтверждено. Введённые данные сохранены. Проверьте актуальное состояние заявки.',
      );
  }
  const available = availableWarehouses(item);
  const splitAvailable = canSplit(item, fields.target);
  const splitLabel =
    snapshot.warehouses.length === 2 ? 'Два склада' : 'Несколько складов';
  return (
    <dialog
      ref={dialog}
      className="employee-editor employee-reservation"
      aria-labelledby="employee-editor-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onClose();
      }}
    >
      <form
        className="employee-editor-form"
        onSubmit={(e) => void save(e)}
        noValidate
      >
        <header className="employee-reserve-heading">
          <p className="employee-muted">Позиция № {product.id}</p>
          <h2 id="employee-editor-title" tabIndex={-1}>
            Резервирование товара
          </h2>
          <p className="employee-reserve-choice-summary">
            {fields.choice === 'none'
              ? 'Склад не выбран'
              : `Выбран: ${fields.choice === 'split' ? splitLabel : (snapshot.warehouses.find((w) => w.id === fields.choice)?.name ?? '—')}`}
          </p>
        </header>
        <div className="employee-product-readonly">
          <strong>{product.clientName}</strong>
          <p>{product.supplierName}</p>
          <div className="employee-reserve-product-meta">
            <span>Артикул: {product.supplierSku}</span>
            <strong>
              {moneyText(product.unitPriceKopecks)} / {product.unit}
            </strong>
          </div>
          {product.syntheticOffer && (
            <p className="employee-muted">
              Цена и предложение из складского каталога, не из исходной заявки.
              Срок в исходной заявке не указан.
            </p>
          )}
        </div>
        <p className="employee-muted">
          Запрошено: {item.requestedQuantity} {item.unit} · В счетах:{' '}
          {item.invoicedQuantity} · Отгружено: {item.shippedQuantity}. Уже
          выставленные количества не изменяются.
        </p>
        <label className="employee-field">
          Количество в заявке
          <input
            ref={first}
            disabled={locked}
            inputMode="numeric"
            value={fields.target}
            onChange={(e) => change('target', e.target.value)}
          />
        </label>
        <fieldset disabled={locked} className="employee-warehouse-options">
          <legend>Выберите склад</legend>
          <div
            className={
              'employee-warehouse-choice-grid' +
              (snapshot.warehouses.length === 3 ? ' employee-three-stores' : '')
            }
          >
            {snapshot.warehouses.map((w) => {
              const stock = item.allocations.find(
                (a) => a.warehouseId === w.id,
              );
              const max = capacity(item, w.id);
              const unavailable = max === 0;
              return (
                <label
                  key={w.id}
                  className={
                    'employee-warehouse-choice' +
                    (fields.choice === w.id
                      ? ' employee-choice-selected'
                      : '') +
                    (unavailable ? ' employee-choice-unavailable' : '')
                  }
                  data-choice={w.id}
                >
                  <span className="employee-choice-heading">
                    <input
                      type="radio"
                      name="reservation-warehouse"
                      value={w.id}
                      checked={fields.choice === w.id}
                      disabled={unavailable}
                      onChange={() => choose(w.id)}
                      aria-label={w.name}
                    />
                    <strong>{w.name}</strong>
                  </span>
                  <span className="employee-choice-stock">
                    Свободно:{' '}
                    <strong>
                      {stock?.available ?? 0} {item.unit}
                    </strong>
                  </span>
                  {(stock?.draft ?? 0) > 0 && (
                    <span className="employee-muted">
                      Ваш резерв: {stock?.draft} · Можно зарезервировать: {max}
                    </span>
                  )}
                  {!unavailable && (
                    <span className="employee-muted">
                      Новый резерв: {offerEta(product.id)}
                      {product.syntheticOffer ? ' (учебный срок)' : ''}
                    </span>
                  )}
                  {allocationTerms(item, w.id, snapshot.documents)
                    .filter((term) =>
                      snapshot.documents.some(
                        (d) =>
                          d.stage !== 'cancelled' &&
                          d.lines.some(
                            (l) =>
                              l.id === item.id &&
                              l.warehouseId === w.id &&
                              l.shippingEta === term,
                          ),
                      ),
                    )
                    .map((term) => (
                      <span key={term} className="employee-muted">
                        По счёту: {term}
                      </span>
                    ))}
                  {unavailable ? (
                    <span className="employee-choice-note">
                      Нет свободного остатка
                    </span>
                  ) : remaining > max ? (
                    <span className="employee-choice-note">
                      Доступна часть количества
                    </span>
                  ) : null}
                </label>
              );
            })}
          </div>
          {(splitAvailable || fields.choice === 'split') && (
            <label
              className={
                'employee-warehouse-choice employee-split-choice' +
                (fields.choice === 'split' ? ' employee-choice-selected' : '')
              }
            >
              <span className="employee-choice-heading">
                <input
                  type="radio"
                  name="reservation-warehouse"
                  value="split"
                  checked={fields.choice === 'split'}
                  disabled={!splitAvailable}
                  onChange={() => choose('split')}
                  aria-label={splitLabel}
                />
                <strong>{splitLabel}</strong>
              </span>
              <span className="employee-muted">
                Распределить количество между доступными складами
              </span>
            </label>
          )}
          {available.length === 0 && (
            <p className="employee-warning">
              Нет свободного остатка на складах. Резервирование недоступно.
            </p>
          )}
        </fieldset>
        <fieldset disabled={locked} className="employee-editor-fields">
          {fields.choice === 'split' ? (
            item.allocations
              .filter(
                (a) =>
                  capacity(item, a.warehouseId) > 0 ||
                  parseQuantity(fields.quantities[a.warehouseId] ?? '') > 0,
              )
              .map(({ warehouseId: id }) => (
                <label className="employee-field" key={id}>
                  Резерв — {snapshot.warehouses.find((w) => w.id === id)?.name}
                  <input
                    inputMode="numeric"
                    value={fields.quantities[id] ?? ''}
                    onChange={(e) => change(id, e.target.value)}
                  />
                </label>
              ))
          ) : fields.choice !== 'none' ? (
            <label className="employee-field employee-field-wide">
              Количество для резерва
              <input
                inputMode="numeric"
                value={fields.quantities[fields.choice] ?? ''}
                onChange={(e) =>
                  change(fields.choice as WarehouseId, e.target.value)
                }
              />
            </label>
          ) : (
            <p className="employee-muted employee-field-wide">
              Новый резерв не выбран. Выберите склад при наличии остатка.
            </p>
          )}
        </fieldset>
        <div className="employee-reserve-total">
          <div>
            <span className="employee-muted">Количество в новом резерве</span>
            <strong>
              {quantity === null ? '—' : quantity + ' ' + item.unit}
            </strong>
          </div>
          <div>
            <span className="employee-muted">Стоимость резерва</span>
            <strong>
              {amount !== null && Number.isSafeInteger(amount)
                ? moneyText(amount)
                : '—'}
            </strong>
          </div>
        </div>
        {quantity !== null && quantity > 0 && quantity < remaining && (
          <p className="employee-warning">
            Частичный резерв: ещё {remaining - quantity} {item.unit} останется
            без резерва.
          </p>
        )}
        {received && quantity !== null && quantity > 0 && (
          <p className="employee-muted">
            Первое резервирование начнёт подбор только этой позиции.
          </p>
        )}
        {item.invoicedQuantity > 0 && (
          <p className="employee-muted">
            Резерв по выставленным счетам сохраняется.
          </p>
        )}
        {zero && originalDraft > 0 && (
          <p className="employee-warning">
            После подтверждения будет снят только резерв до счёта.
            {targetChanged
              ? ' Изменение количества не будет сохранено при снятии резерва. Для его изменения откройте карточку заново.'
              : ' Количество в заявке не изменится.'}
          </p>
        )}
        {stale && (
          <p role="alert" className="employee-warning">
            Заявка изменилась после открытия формы. Проверьте данные, закройте и
            откройте форму заново. Старый черновик не будет сохранён поверх
            новой версии.
          </p>
        )}
        {(localError || error) && (
          <p role="alert" className="employee-error">
            {error ?? localError}
          </p>
        )}
        <div className="employee-actions employee-reserve-actions">
          <button
            type="button"
            className="employee-button employee-secondary"
            disabled={locked}
            onClick={onClose}
          >
            Отмена
          </button>
          {originalDraft > 0 && !zero && (
            <button
              type="button"
              className="employee-button employee-secondary"
              disabled={locked || stale || error !== null}
              onClick={() => choose('none')}
            >
              Снять резерв
            </button>
          )}
          {showSubmit && (
            <button
              type="submit"
              className="employee-button employee-primary"
              disabled={locked || stale || error !== null}
            >
              {locked ? 'Сохраняем…' : cta}
            </button>
          )}
          {error && (
            <button
              type="button"
              className="employee-button employee-secondary"
              disabled={locked}
              onClick={() => {
                dialog.current
                  ?.querySelector<HTMLElement>('#employee-editor-title')
                  ?.focus({ preventScroll: true });
                onRefresh();
              }}
            >
              Обновить данные
            </button>
          )}
        </div>
      </form>
    </dialog>
  );
}
