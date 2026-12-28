import { describe, it, expect } from 'vitest';
import type { Item, StockView, Warehouse, WarehouseId } from '../api';
import { significantStock } from './stock-disclosure';

const warehouses: Warehouse[] = [
  { id: 'fast', name: 'Основной склад', leadBusinessDays: 3 },
  { id: 'regional', name: 'Региональный склад', leadBusinessDays: 7 },
  { id: 'long', name: 'Удалённый склад', leadBusinessDays: 10 },
];
const zero = (warehouseId: WarehouseId): StockView => ({
  warehouseId,
  onHand: 0,
  reserved: 0,
  available: 0,
  draft: 0,
  committed: 0,
  shipped: 0,
});
const item = (
  ...allocations: StockView[]
): Pick<Item, 'id' | 'allocations'> => ({ id: 1, allocations });
const ids = (entries: ReturnType<typeof significantStock>) =>
  entries.map((e) => e.warehouse.id);
describe('compact stock disclosure', () => {
  it('hides all unused zero warehouses', () =>
    expect(
      ids(
        significantStock(
          item(
            {
              ...zero('fast'),
              onHand: 85,
              available: 77,
              draft: 8,
              reserved: 8,
            },
            zero('regional'),
            zero('long'),
          ),
          warehouses,
          [],
        ),
      ),
    ).toEqual(['fast']));
  it('shows no warehouse when all zero and no history', () =>
    expect(
      significantStock(
        item(...warehouses.map((w) => zero(w.id))),
        warehouses,
        [],
      ),
    ).toEqual([]));
  it.each([
    'onHand',
    'reserved',
    'available',
    'draft',
    'committed',
    'shipped',
  ] as const)('keeps warehouse when %s alone is positive', (metric) =>
    expect(
      ids(
        significantStock(
          item(
            zero('fast'),
            { ...zero('regional'), [metric]: 1 },
            zero('long'),
          ),
          warehouses,
          [],
        ),
      ),
    ).toEqual(['regional']),
  );
  it('keeps exact product/warehouse history even when all metrics zero', () => {
    const result = significantStock(
      item(zero('fast'), zero('regional'), zero('long')),
      warehouses,
      [
        { productId: 1, warehouseId: 'long' },
        { productId: 2, warehouseId: 'regional' },
        { productId: 1, warehouseId: 'long' },
      ],
    );
    expect(ids(result)).toEqual(['long']);
    expect(result[0].hasMovement).toBe(true);
  });
  it('prioritizes active reserve over available stock and historical movement', () =>
    expect(
      ids(
        significantStock(
          item(
            { ...zero('fast'), onHand: 85, available: 85 },
            { ...zero('regional'), draft: 4, reserved: 4 },
            zero('long'),
          ),
          warehouses,
          [{ productId: 1, warehouseId: 'long' }],
        ),
      ),
    ).toEqual(['regional', 'fast', 'long']));
  it('uses actual profile ordering for equal priority without changing inputs', () => {
    const allocations = [
      { ...zero('long'), draft: 3 },
      { ...zero('regional'), draft: 2 },
      { ...zero('fast'), draft: 1 },
    ];
    expect(ids(significantStock(item(...allocations), warehouses, []))).toEqual(
      ['fast', 'regional', 'long'],
    );
    expect(allocations.map((a) => a.warehouseId)).toEqual([
      'long',
      'regional',
      'fast',
    ]);
  });
  it('retains both meaningful legacy warehouses, active remote first', () => {
    const legacy: Warehouse[] = [
      { id: 'main', name: 'Основной склад', leadBusinessDays: 1 },
      { id: 'remote', name: 'Удалённый склад', leadBusinessDays: 5 },
    ];
    expect(
      ids(
        significantStock(
          item(
            { ...zero('main'), onHand: 60, available: 60 },
            {
              ...zero('remote'),
              onHand: 25,
              available: 17,
              draft: 8,
              reserved: 8,
            },
          ),
          legacy,
          [],
        ),
      ),
    ).toEqual(['remote', 'main']);
  });
  it('does not fabricate a warehouse from movements outside current profile', () =>
    expect(
      significantStock(item(zero('fast')), warehouses, [
        { productId: 1, warehouseId: 'main' },
      ]),
    ).toEqual([]));
});
