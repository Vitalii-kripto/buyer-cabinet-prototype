import { describe, it, expect } from 'vitest';
import type { Item } from '../api';
import {
  initialSelection,
  chooseWarehouse,
  validateSelection,
} from './employee-selection';
import type { SelectionFields } from './employee-selection';
const item: Item = {
  id: 1,
  sourceId: 1,
  clientName: 'Товар',
  requestedQuantity: 8,
  targetQuantity: 8,
  quantity: 8,
  unit: 'шт.',
  supplierName: 'Поставщик',
  supplierSku: 'SKU',
  unitPriceKopecks: 100,
  lineTotalKopecks: 800,
  status: 'matched',
  excluded: false,
  selectedQuantity: 8,
  reservedQuantity: 8,
  invoicedQuantity: 0,
  paidQuantity: 0,
  shippedQuantity: 0,
  remainingQuantity: 8,
  unselectedQuantity: 0,
  shippingEta: null,
  allocations: [
    {
      warehouseId: 'main',
      onHand: 60,
      reserved: 8,
      available: 52,
      draft: 8,
      committed: 0,
      shipped: 0,
    },
    {
      warehouseId: 'remote',
      onHand: 25,
      reserved: 0,
      available: 25,
      draft: 0,
      committed: 0,
      shipped: 0,
    },
  ],
};
const fields: SelectionFields = {
  target: '8',
  main: '8',
  remote: '0',
  choice: 'main',
};
const withoutDraft = (i: Item = item): Item => ({
  ...i,
  allocations: i.allocations.map((a) => ({
    ...a,
    available: a.available + a.draft,
    reserved: a.reserved - a.draft,
    draft: 0,
  })),
});
const withStock = (m: number, r: number): Item => ({
  ...withoutDraft(),
  allocations: [
    {
      warehouseId: 'main',
      onHand: m,
      reserved: 0,
      available: m,
      draft: 0,
      committed: 0,
      shipped: 0,
    },
    {
      warehouseId: 'remote',
      onHand: r,
      reserved: 0,
      available: r,
      draft: 0,
      committed: 0,
      shipped: 0,
    },
  ],
});
describe('reservation card', () => {
  it('loads existing main draft exactly', () =>
    expect(initialSelection(item)).toEqual(fields));
  it('loads existing split unchanged even when main has enough', () =>
    expect(
      initialSelection({
        ...item,
        allocations: [
          { ...item.allocations[0], draft: 5 },
          { ...item.allocations[1], draft: 3 },
        ],
      }),
    ).toEqual({ ...fields, main: '5', remote: '3', choice: 'split' }));
  it('defaults to main when enough', () =>
    expect(initialSelection(withStock(8, 20))).toEqual(fields));
  it('defaults to remote when main lacks stock and remote sufficient', () =>
    expect(initialSelection(withStock(2, 8))).toEqual({
      ...fields,
      main: '0',
      remote: '8',
      choice: 'remote',
    }));
  it('remote-only tenth defaults to remote', () =>
    expect(
      initialSelection({ ...withStock(0, 30), targetQuantity: 4 }),
    ).toEqual({ target: '4', main: '0', remote: '4', choice: 'remote' }));
  it('splits when neither warehouse can fulfill alone', () =>
    expect(initialSelection(withStock(5, 4))).toEqual({
      ...fields,
      main: '5',
      remote: '3',
      choice: 'split',
    }));
  it('partial split does not overrun stock', () =>
    expect(initialSelection(withStock(2, 3))).toEqual({
      ...fields,
      main: '2',
      remote: '3',
      choice: 'split',
    }));
  it('partial single does not overrun stock', () =>
    expect(initialSelection(withStock(0, 3))).toEqual({
      ...fields,
      main: '0',
      remote: '3',
      choice: 'remote',
    }));
  it('no capacity means no selected warehouse', () =>
    expect(initialSelection(withStock(0, 0))).toEqual({
      ...fields,
      main: '0',
      remote: '0',
      choice: 'none',
    }));
  it('switching warehouses prefills remaining target limited by capacity', () =>
    expect(
      chooseWarehouse(
        { ...withStock(10, 3), invoicedQuantity: 2 },
        fields,
        'remote',
      ),
    ).toEqual({ ...fields, main: '0', remote: '3', choice: 'remote' }));
  it('does not choose zero capacity warehouse', () =>
    expect(chooseWarehouse(withStock(0, 30), fields, 'main').choice).toBe(
      'none',
    ));
  it('retains own draft in available limit', () =>
    expect(
      validateSelection(item, { ...fields, target: '60', main: '60' }).input
        ?.allocations,
    ).toEqual([{ warehouseId: 'main', quantity: 60 }]));
  it('supports split positive rows only', () =>
    expect(
      validateSelection(item, {
        ...fields,
        main: '5',
        remote: '3',
        choice: 'split',
      }).input?.allocations,
    ).toEqual([
      { warehouseId: 'main', quantity: 5 },
      { warehouseId: 'remote', quantity: 3 },
    ]));
  it('rejects oversell', () =>
    expect(
      validateSelection(item, { ...fields, target: '61', main: '61' }).error,
    ).toBeTruthy());
  it('rejects sum above target', () =>
    expect(
      validateSelection(item, { ...fields, remote: '1', choice: 'split' })
        .error,
    ).toBeTruthy());
  it('release keeps target and omits zero allocations', () =>
    expect(
      validateSelection(item, chooseWarehouse(item, fields, 'none')).input,
    ).toEqual({ targetQuantity: 8, excluded: false, allocations: [] }));
  it('received first reserve sends only chosen product allocation', () =>
    expect(
      validateSelection(withoutDraft(), initialSelection(withoutDraft())).input,
    ).toEqual({
      targetQuantity: 8,
      excluded: false,
      allocations: [{ warehouseId: 'main', quantity: 8 }],
    }));
  it('historical exclusion initially no reserve, unrelated quantity change preserves exclusion', () => {
    const i = { ...withoutDraft(), excluded: true };
    const f = initialSelection(i);
    expect(f.choice).toBe('none');
    expect(validateSelection(i, { ...f, target: '10' }).input).toEqual({
      targetQuantity: 10,
      excluded: true,
      allocations: [],
    });
  });
  it('explicit reserve re-includes historical exclusion', () => {
    const i = { ...withoutDraft(), excluded: true };
    expect(
      validateSelection(i, chooseWarehouse(i, initialSelection(i), 'main'))
        .input?.excluded,
    ).toBe(false);
  });
  it('cannot reduce below issued', () =>
    expect(
      validateSelection(
        { ...item, invoicedQuantity: 8 },
        { ...fields, target: '7', main: '0' },
      ).error,
    ).toBeTruthy());
  it('cannot reserve committed quantity twice', () =>
    expect(
      validateSelection({ ...item, invoicedQuantity: 8 }, fields).error,
    ).toBeTruthy());
  it('can reserve additional units after shipped', () =>
    expect(
      validateSelection(
        { ...item, invoicedQuantity: 8, shippedQuantity: 8 },
        { ...fields, target: '10', main: '0', remote: '2', choice: 'remote' },
      ).input?.allocations,
    ).toEqual([{ warehouseId: 'remote', quantity: 2 }]));
  it.each(['', '0', '-1', '1.5', '1e3', '1000001', 'Infinity'])(
    'rejects target %s',
    (target) =>
      expect(validateSelection(item, { ...fields, target }).error).toBeTruthy(),
  );
  it.each(['', '-1', '1.5', '1e3', '1000001'])(
    'rejects allocation %s',
    (main) =>
      expect(validateSelection(item, { ...fields, main }).error).toBeTruthy(),
  );
});
