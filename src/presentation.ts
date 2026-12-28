import type { Document, Snapshot, WarehouseId } from './api';
import { documentParts } from './types';
export const batchLabels: Record<Document['stage'], string> = {
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
  cancelled: 'Счёт отозван',
  partially_shipped: 'Частично отгружено',
};
export function warehouseName(snapshot: Snapshot, id: WarehouseId) {
  return snapshot.warehouses.find((w) => w.id === id)?.name ?? id;
}
// A short, workspace-local reference, not the immutable document number.
export function invoiceReference(s: Snapshot, d: Document) {
  const ordered = [...s.documents].sort((a, b) => a.revision - b.revision);
  const index = ordered.findIndex((entry) => entry.documentId === d.documentId);
  return index < 0
    ? d.number
    : s.orderNumber + '-' + String(index + 1).padStart(3, '0');
}
export function displayDate(date: string) {
  return new Date(date).toLocaleString('ru-RU', {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}
export function plannedDateText(date: string) {
  return date.split('-').reverse().join('.');
}
export function statusCopy(s: Snapshot) {
  const v = s.view;
  if (v.complete)
    return v.shippedQuantity
      ? 'Обработка выбранных товаров завершена.'
      : 'Все оставшиеся позиции исключены из обработки.';
  if (v.partial)
    return 'Часть товаров уже отгружена. Остальные позиции продолжают обрабатываться.';
  if (s.stage === 'received')
    return 'Мы получили вашу заявку. Начнём подбор товаров.';
  return (
    'Подобрано позиций: ' +
    v.matched +
    ' из ' +
    v.count +
    (s.invoiceSelectionAvailable
      ? '. Счета могут объединять товары разных складов, сроки — по товарам.'
      : '. Счета формируются по складам, сроки — по товарам.')
  );
}

// A partly selected row may already be marked matched, but its outstanding quantity still matters.
export function pendingSelection(s: Snapshot) {
  return s.view.items.filter((i) => !i.excluded && i.unselectedQuantity > 0);
}
export function buyerNextStep(s: Snapshot): string {
  const pending = pendingSelection(s).length;
  const awaiting = s.documents.filter((d) => d.stage === 'invoiced');
  const remainder = pending ? ' Остальные товары ещё подбираются.' : '';
  const drafts = s.view.items.some((i) =>
    i.allocations.some((a) => a.draft > 0),
  );
  const parts = s.documents.flatMap(documentParts);
  const otherActive = parts.some(
    (p) => p.stage === 'paid' || p.stage === 'preparing',
  );
  if (awaiting.length) {
    const stores = [
      ...new Set(
        awaiting.flatMap((d) =>
          documentParts(d).map((p) => warehouseName(s, p.warehouseId)),
        ),
      ),
    ].join(', ');
    return (
      (awaiting.length > 1
        ? 'Скачайте учебные счета. Реальная оплата не требуется. '
        : 'Скачайте учебный счёт. Реальная оплата не требуется. ') +
      (awaiting.length > 1
        ? 'Счета ожидают отметки оплаты: '
        : 'Счёт ожидает отметки оплаты: ') +
      stores +
      (awaiting.some((d) => d.warehouseId === null)
        ? ' · ' + awaiting.map((d) => invoiceReference(s, d)).join(', ')
        : '') +
      '.' +
      remainder +
      (drafts ? ' По новым резервам ожидаются счета.' : '') +
      (otherActive ? ' Оплаченные партии продолжают обрабатываться.' : '')
    );
  }
  if (s.view.complete)
    return 'Обработка завершена. От вас действий не требуется.';
  if (s.stage === 'received')
    return 'Ожидайте подбора товаров. От вас действий не требуется.';
  const preparing = parts.some((p) => p.stage === 'preparing'),
    paid = parts.some((p) => p.stage === 'paid');
  if (preparing || paid)
    return (
      (preparing && paid
        ? 'Ожидайте подготовки и отгрузки оплаченных партий.'
        : preparing
          ? 'Ожидайте отгрузки подготовленных партий.'
          : 'Ожидайте подготовки товаров к отгрузке.') +
      remainder +
      (drafts ? ' По новым резервам ожидается счёт.' : '') +
      ' От вас действий не требуется.'
    );
  if (drafts)
    return (
      'Ожидайте выставления счёта по подобранным товарам.' +
      remainder +
      ' От вас действий не требуется.'
    );
  return 'Ожидайте подбора оставшихся товаров. От вас действий не требуется.';
}
export function costCopy(s: Snapshot) {
  if (pendingSelection(s).length > 0)
    return {
      label: 'Предварительная стоимость',
      note: 'Итог может измениться после подбора оставшихся товаров.',
    };
  if (s.view.items.some((i) => i.allocations.some((a) => a.draft > 0)))
    return {
      label: 'Сумма выбранных товаров',
      note: 'До выставления счёта стоимость может измениться.',
    };
  return {
    label: 'Сумма выбранных товаров',
    note: s.documents.some((d) => d.stage !== 'cancelled')
      ? 'Суммы выставленных счетов зафиксированы в документах.'
      : 'Нет товаров для выставления счёта.',
  };
}
export function orderSteps(s: Snapshot): { label: string; state: string }[] {
  const hasDocuments = s.documents.some((d) => d.stage !== 'cancelled'),
    pending = pendingSelection(s).length > 0;
  const drafts = s.view.items.some((i) =>
    i.allocations.some((a) => a.draft > 0),
  );
  const matching =
    s.stage !== 'received' &&
    !s.view.complete &&
    (pending || drafts || !hasDocuments);
  return [
    {
      label: 'Заявка получена',
      state: s.stage === 'received' ? 'Текущий' : 'Пройден',
    },
    {
      label: 'Подбор товаров',
      state:
        s.stage === 'received'
          ? 'Предстоит'
          : matching
            ? 'В работе'
            : 'Пройден',
    },
    {
      label: 'Счета и отгрузка по партиям',
      state: s.view.complete
        ? hasDocuments
          ? 'Завершено'
          : 'Не требуется'
        : hasDocuments
          ? 'В работе'
          : 'Предстоит',
    },
  ];
}
