import type { Item, SelectionInput, WarehouseId } from '../api';

export type WarehouseChoice = WarehouseId | 'split' | 'none';
export type SelectionFields = {
  target: string;
  main: string;
  remote: string;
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

export function chooseWarehouse(
  item: Item,
  fields: SelectionFields,
  choice: WarehouseChoice,
): SelectionFields {
  const remaining = outstanding(item, fields.target);
  const main = capacity(item, 'main'),
    remote = capacity(item, 'remote');
  if (choice === 'main' && main > 0)
    return {
      ...fields,
      choice,
      main: String(Math.min(main, remaining)),
      remote: '0',
    };
  if (choice === 'remote' && remote > 0)
    return {
      ...fields,
      choice,
      main: '0',
      remote: String(Math.min(remote, remaining)),
    };
  if (choice === 'split' && main > 0 && remote > 0 && remaining >= 2) {
    const first = Math.min(main, remaining - 1);
    return {
      ...fields,
      choice,
      main: String(first),
      remote: String(Math.min(remote, remaining - first)),
    };
  }
  return { ...fields, choice: 'none', main: '0', remote: '0' };
}

export function initialSelection(item: Item): SelectionFields {
  const main =
    item.allocations.find((a) => a.warehouseId === 'main')?.draft ?? 0;
  const remote =
    item.allocations.find((a) => a.warehouseId === 'remote')?.draft ?? 0;
  const fields: SelectionFields = {
    target: String(item.targetQuantity),
    main: String(main),
    remote: String(remote),
    choice:
      main && remote ? 'split' : main ? 'main' : remote ? 'remote' : 'none',
  };
  // Opening existing reservations never reallocates them; historical exclusion
  // stays untouched until an explicit positive reservation.
  if (main || remote || item.excluded) return fields;
  const remaining = outstanding(item, fields.target);
  const m = capacity(item, 'main'),
    r = capacity(item, 'remote');
  if (!remaining) return fields;
  const choice: WarehouseChoice =
    m >= remaining
      ? 'main'
      : r >= remaining
        ? 'remote'
        : m > 0 && r > 0 && remaining >= 2
          ? 'split'
          : m > 0
            ? 'main'
            : r > 0
              ? 'remote'
              : 'none';
  return chooseWarehouse(item, fields, choice);
}

export function validateSelection(
  item: Item,
  fields: SelectionFields,
): { input: SelectionInput; error?: never } | { error: string; input?: never } {
  const target = parseQuantity(fields.target);
  const main = parseQuantity(fields.main),
    remote = parseQuantity(fields.remote);
  if (![target, main, remote].every(validQuantity) || target === 0)
    return {
      error:
        'Укажите целые количества: в заявке от 1 до 1 000 000, в резерве от 0 до 1 000 000.',
    };
  if (
    target < item.invoicedQuantity ||
    main + remote + item.invoicedQuantity > target
  )
    return {
      error:
        'Сумма резерва и уже выставленного количества не может превышать количество в заявке.',
    };
  if (
    (fields.choice === 'main' && remote > 0) ||
    (fields.choice === 'remote' && main > 0) ||
    (fields.choice === 'none' && main + remote > 0)
  )
    return { error: 'Укажите склад для выбранного количества.' };
  const allocations: SelectionInput['allocations'] = [];
  for (const [warehouseId, quantity] of [
    ['main', main],
    ['remote', remote],
  ] as const) {
    if (quantity > capacity(item, warehouseId))
      return { error: 'Недостаточно свободного остатка на выбранном складе.' };
    if (quantity > 0) allocations.push({ warehouseId, quantity });
  }
  return {
    input: {
      targetQuantity: target,
      excluded: allocations.length ? false : item.excluded,
      allocations,
    },
  };
}
