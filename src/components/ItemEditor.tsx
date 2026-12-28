import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import type {
  AddItemInput,
  Item,
  OfferInput,
  PatchItemInput,
  Snapshot,
} from '../api';
import { moneyText } from '../order-format';
import { parsePrice } from './employee-price';

export type EditDraft = {
  sessionId: string;
  revision: number;
  item: Item | null;
  stage: 'received' | 'matching';
  kind: 'add' | 'edit' | 'remove';
};

type Props = {
  draft: EditDraft;
  snapshot: Snapshot;
  busy: boolean;
  error: string | null;
  onAdd: (input: AddItemInput, revision: number) => Promise<boolean>;
  onEdit: (
    id: number,
    input: PatchItemInput,
    revision: number,
  ) => Promise<boolean>;
  onRemove: (id: number, revision: number) => Promise<boolean>;
  onRefresh: () => void;
  onClose: (saved: boolean) => void;
};

function priceInput(kopecks: number | null): string {
  if (kopecks === null) return '';
  return (
    String(Math.floor(kopecks / 100)) +
    ',' +
    String(kopecks % 100).padStart(2, '0')
  );
}

export default function ItemEditor({
  draft,
  snapshot,
  busy,
  error,
  onAdd,
  onEdit,
  onRemove,
  onRefresh,
  onClose,
}: Props) {
  const original = draft.item;
  const [clientName, setClientName] = useState(original?.clientName ?? '');
  const [quantity, setQuantity] = useState(String(original?.quantity ?? 1));
  const [unit, setUnit] = useState(original?.unit ?? 'шт.');
  const [hasOffer, setHasOffer] = useState(original?.status === 'matched');
  const [supplierName, setSupplierName] = useState(
    original?.supplierName ?? '',
  );
  const [supplierSku, setSupplierSku] = useState(original?.supplierSku ?? '');
  const [price, setPrice] = useState(
    priceInput(original?.unitPriceKopecks ?? null),
  );
  const [shippingEta, setShippingEta] = useState(original?.shippingEta ?? '');
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const initialFocus = useRef<HTMLInputElement>(null);
  const cancelFocus = useRef<HTMLButtonElement>(null);
  const remove = draft.kind === 'remove';
  const add = draft.kind === 'add';
  const canOffer = draft.stage === 'matching' && !add;
  const locked = busy || submitting;
  const stale =
    snapshot.sessionId !== draft.sessionId ||
    snapshot.revision !== draft.revision ||
    snapshot.stage !== draft.stage;
  const kopecks = parsePrice(price);
  const qty = /^\d+$/.test(quantity.trim()) ? Number(quantity) : NaN;
  const validQty = Number.isSafeInteger(qty) && qty >= 1 && qty <= 1_000_000;
  const line =
    validQty && kopecks !== null && Number.isSafeInteger(qty * kopecks)
      ? qty * kopecks
      : null;
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    if (remove) cancelFocus.current?.focus();
    else initialFocus.current?.focus();
    return () => {
      if (node.open) node.close();
    };
  }, [remove]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || stale || error || inFlight.current) return;
    setLocalError(null);
    const name = clientName.trim(),
      units = unit.trim();
    const fail = (message: string) => setLocalError(message);
    const input: PatchItemInput = {};
    if (!remove) {
      if (
        !name ||
        name.length > 240 ||
        !units ||
        units.length > 40 ||
        !validQty
      )
        return fail(
          'Укажите наименование, единицу измерения и целое количество от 1 до 1 000 000.',
        );
      if (add && snapshot.view.count >= 100)
        return fail('В заявке может быть не более 100 позиций.');
      if (!add && original) {
        if (name !== original.clientName) input.clientName = name;
        if (qty !== original.quantity) input.quantity = qty;
        if (units !== original.unit) input.unit = units;
        if (canOffer) {
          if (hasOffer) {
            const supplier = supplierName.trim(),
              sku = supplierSku.trim(),
              eta = shippingEta.trim() || null;
            if (
              !supplier ||
              supplier.length > 240 ||
              !sku ||
              sku.length > 120 ||
              shippingEta.trim().length > 240 ||
              kopecks === null
            )
              return fail(
                'Заполните товар поставщика, артикул и цену от 0 до 1 000 000 000 ₽ (до двух знаков после запятой).',
              );
            if (line === null)
              return fail('Сумма позиции превышает допустимый предел.');
            const sum =
              BigInt(snapshot.view.totalKopecks ?? 0) -
              BigInt(original.lineTotalKopecks ?? 0) +
              BigInt(line);
            if (sum > BigInt(Number.MAX_SAFE_INTEGER))
              return fail('Итог заявки превышает допустимый предел.');
            const offer: OfferInput = {
              supplierName: supplier,
              supplierSku: sku,
              unitPriceKopecks: kopecks,
              shippingEta: eta,
            };
            if (
              supplier !== original.supplierName ||
              sku !== original.supplierSku ||
              kopecks !== original.unitPriceKopecks ||
              eta !== original.shippingEta
            )
              input.offer = offer;
          } else if (original.status === 'matched') input.offer = null;
        }
      }
    }
    inFlight.current = true;
    setSubmitting(true);
    let ok = false;
    try {
      if (remove && original) ok = await onRemove(original.id, draft.revision);
      else if (add)
        ok = await onAdd(
          { clientName: name, quantity: qty, unit: units },
          draft.revision,
        );
      else if (original) ok = await onEdit(original.id, input, draft.revision);
    } catch {
      // Parent normally returns false with a safe error. Do not replay a failed operation.
      ok = false;
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
    if (ok) onClose(true);
    else
      fail(
        'Изменения не подтверждены. Введённые данные сохранены в форме. Проверьте состояние заявки перед повторной попыткой.',
      );
  }

  return (
    <dialog
      ref={dialog}
      className="employee-editor"
      aria-labelledby="employee-editor-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose(false);
      }}
    >
      <form
        onSubmit={(event) => void save(event)}
        className="employee-editor-form"
        noValidate
      >
        <h2 id="employee-editor-title">
          {remove
            ? 'Удалить позицию?'
            : add
              ? 'Добавить товар'
              : `Редактировать позицию № ${original?.id}`}
        </h2>
        {remove ? (
          <p>{original?.clientName}. Позиция будет удалена из заявки.</p>
        ) : (
          <>
            <fieldset disabled={locked} className="employee-editor-fields">
              <label className="employee-field employee-field-wide">
                Наименование товара
                <input
                  ref={initialFocus}
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  maxLength={240}
                  required
                />
              </label>
              <label className="employee-field">
                Количество
                <input
                  inputMode="numeric"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  required
                />
              </label>
              <label className="employee-field">
                Единица измерения
                <input
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  maxLength={40}
                  required
                />
              </label>
            </fieldset>
            {canOffer && (
              <fieldset
                disabled={locked}
                className="employee-editor-fields employee-offer-fields"
              >
                <legend>Предложение поставщика</legend>
                <label className="employee-check employee-field-wide">
                  <input
                    type="checkbox"
                    checked={hasOffer}
                    onChange={(e) => setHasOffer(e.target.checked)}
                  />{' '}
                  Предложение подобрано
                </label>
                {hasOffer ? (
                  <>
                    <label className="employee-field employee-field-wide">
                      Товар поставщика
                      <input
                        value={supplierName}
                        onChange={(e) => setSupplierName(e.target.value)}
                        maxLength={240}
                        required
                      />
                    </label>
                    <label className="employee-field">
                      Артикул
                      <input
                        value={supplierSku}
                        onChange={(e) => setSupplierSku(e.target.value)}
                        maxLength={120}
                        required
                      />
                    </label>
                    <label className="employee-field">
                      Цена за единицу, ₽
                      <input
                        inputMode="decimal"
                        value={price}
                        onChange={(e) => setPrice(e.target.value)}
                        required
                      />
                    </label>
                    <label className="employee-field employee-field-wide">
                      Срок отгрузки (необязательно)
                      <input
                        value={shippingEta}
                        onChange={(e) => setShippingEta(e.target.value)}
                        maxLength={240}
                      />
                    </label>
                    {line !== null && (
                      <p className="employee-field-wide employee-muted">
                        Расчётная сумма позиции: {moneyText(line)}
                      </p>
                    )}
                  </>
                ) : (
                  <p className="employee-field-wide employee-muted">
                    Позиция останется в подборе, без цены и суммы.
                  </p>
                )}
              </fieldset>
            )}
            {add && (
              <p className="employee-muted">
                Новый товар добавляется без предложения поставщика.
              </p>
            )}
          </>
        )}
        {stale && (
          <p role="alert" className="employee-warning">
            Заявка изменилась после открытия формы. Проверьте актуальные данные,
            закройте форму и откройте её заново. Сохранение старой версии
            недоступно.
          </p>
        )}
        {(localError || error) && (
          <p role="alert" className="employee-error">
            {error ?? localError}
          </p>
        )}
        <div className="employee-actions">
          <button
            ref={cancelFocus}
            type="button"
            className="employee-button employee-secondary"
            disabled={locked}
            onClick={() => onClose(false)}
          >
            Отмена
          </button>
          <button
            type="submit"
            className="employee-button employee-primary"
            disabled={locked || stale || error !== null}
          >
            {locked ? 'Сохраняем…' : remove ? 'Удалить позицию' : 'Сохранить'}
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
      </form>
    </dialog>
  );
}
