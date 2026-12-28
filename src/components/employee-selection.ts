import type { Item, SelectionInput, WarehouseId } from '../api';

export type WarehouseChoice = WarehouseId | 'split' | 'none';
export type SelectionFields = {
  target: string;
  quantities: Partial<Record<WarehouseId, string>>;
  choice: WarehouseChoice;
};
export const parseQuantity = (raw: string) =>
  /^\d+$/.test(raw.trim()) ? Number(raw) : NaN;
export const validQuantity = (n: number) =>
  Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000;

export function capacity(item: Item, warehouseId: WarehouseId) {
  const stock = item.allocations.find((a) => a.warehouseId === warehouseId);
  return stock ? stock.available + stock.draft : 0;
}
export function outstanding(item: Item, target: string) {
  const n = parseQuantity(target);
  return validQuantity(n) && n >= item.invoicedQuantity
    ? n - item.invoicedQuantity
    : 0;
}
export function availableWarehouses(item: Item): WarehouseId[] {
  return item.allocations
    .filter((a) => capacity(item, a.warehouseId) > 0)
    .map((a) => a.warehouseId);
}
export function splitAvailable(item: Item, target: string) {
  return (
    availableWarehouses(item).length >= 2 && outstanding(item, target) >= 2
  );
}
export function chooseWarehouse(
  item: Item,
  fields: SelectionFields,
  choice: WarehouseChoice,
): SelectionFields {
  const remaining = outstanding(item, fields.target);
  const quantities: SelectionFields['quantities'] = Object.fromEntries(
    item.allocations.map((a) => [a.warehouseId, '0']),
  );
  const available = availableWarehouses(item);
  if (choice === 'split' && splitAvailable(item, fields.target)) {
    // Allocate in profile order, leaving at least one unit for another store.
    let rest = remaining;
    available.forEach((id, index) => {
      const q = Math.min(capacity(item, id), index === 0 ? rest - 1 : rest);
      quantities[id] = String(q);
      rest -= q;
    });
    return { ...fields, choice, quantities };
  }
  if (choice !== 'none' && choice !== 'split' && available.includes(choice)) {
    quantities[choice] = String(Math.min(capacity(item, choice), remaining));
    return { ...fields, choice, quantities };
  }
  return { ...fields, choice: 'none', quantities };
}
export function initialSelection(item: Item): SelectionFields {
  const drafts = item.allocations.filter((a) => a.draft > 0);
  const fields: SelectionFields = {
    target: String(item.targetQuantity),
    quantities: Object.fromEntries(
      item.allocations.map((a) => [a.warehouseId, String(a.draft)]),
    ),
    choice: drafts.length > 1 ? 'split' : (drafts[0]?.warehouseId ?? 'none'),
  };
  if (drafts.length || item.excluded) return fields;
  const remaining = outstanding(item, fields.target);
  if (!remaining) return fields;
  const available = availableWarehouses(item);
  const sufficient = available.find((id) => capacity(item, id) >= remaining);
  const choice =
    sufficient ??
    (splitAvailable(item, fields.target) ? 'split' : (available[0] ?? 'none'));
  return chooseWarehouse(item, fields, choice);
}
export function validateSelection(
  item: Item,
  fields: SelectionFields,
): { input: SelectionInput; error?: never } | { error: string; input?: never } {
  const ids = item.allocations.map((a) => a.warehouseId);
  if (
    Object.keys(fields.quantities).some(
      (id) => !ids.some((actual) => actual === id),
    ) ||
    (fields.choice !== 'split' &&
      fields.choice !== 'none' &&
      !ids.includes(fields.choice))
  )
    return { error: 'Выбранный склад не входит в текущую заявку.' };
  const target = parseQuantity(fields.target);
  const rows = ids.map((warehouseId) => ({
    warehouseId,
    quantity: parseQuantity(fields.quantities[warehouseId] ?? ''),
  }));
  if (
    ![target, ...rows.map((r) => r.quantity)].every(validQuantity) ||
    target === 0
  )
    return {
      error:
        'Укажите целые количества: в заявке от 1 до 1 000 000, в резерве от 0 до 1 000 000.',
    };
  const allocations = rows.filter((r) => r.quantity > 0);
  if (
    target < item.invoicedQuantity ||
    allocations.reduce((s, a) => s + a.quantity, 0) + item.invoicedQuantity >
      target
  )
    return {
      error:
        'Сумма резерва и уже выставленного количества не может превышать количество в заявке.',
    };
  if (
    allocations.some(
      (a) => fields.choice !== 'split' && a.warehouseId !== fields.choice,
    )
  )
    return { error: 'Укажите склад для выбранного количества.' };
  if (allocations.some((a) => a.quantity > capacity(item, a.warehouseId)))
    return { error: 'Недостаточно свободного остатка на выбранном складе.' };
  if (
    fields.choice === 'split' &&
    allocations.length > 0 &&
    !splitAvailable(item, fields.target)
  )
    return { error: 'Распределение между складами недоступно.' };
  return {
    input: {
      targetQuantity: target,
      excluded: allocations.length ? false : item.excluded,
      allocations,
    },
  };
}
