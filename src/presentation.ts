import type { Document, Snapshot, WarehouseId } from './api';
export const batchLabels: Record<Document['stage'], string> = {
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
  cancelled: 'Счёт отозван',
};
export function warehouseName(snapshot: Snapshot, id: WarehouseId) {
  return snapshot.warehouses.find((w) => w.id === id)?.name ?? id;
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
    '. Счета и сроки зависят от склада.'
  );
}
