import { describe, it, expect } from 'vitest';
import type { Item } from '../api';
import {
  initialSelection as initial,
  chooseWarehouse as choose,
  validateSelection as validate,
} from './employee-selection';
import type { SelectionFields, WarehouseChoice } from './employee-selection';
type LegacyFields = {
  target: string;
  main: string;
  remote: string;
  choice: WarehouseChoice;
};
const toFields = ({
  target,
  main,
  remote,
  choice,
}: LegacyFields): SelectionFields => ({
  target,
  choice,
  quantities: { main, remote },
});
const fromFields = (f: SelectionFields): LegacyFields => ({
  target: f.target,
  choice: f.choice,
  main: f.quantities.main ?? '',
  remote: f.quantities.remote ?? '',
});
const initialSelection = (i: Item) => fromFields(initial(i));
const chooseWarehouse = (i: Item, f: LegacyFields, c: WarehouseChoice) =>
  fromFields(choose(i, toFields(f), c));
const validateSelection = (i: Item, f: LegacyFields) =>
  validate(i, toFields(f));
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
const fields: LegacyFields = {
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

describe('three warehouse profile', () => {
  const ids = ['fast', 'regional', 'long'] as const;
  const three = (
    assigned: (typeof ids)[number],
    target = 8,
    stock = 30,
    draft = 0,
    issued = 0,
  ): Item => ({
    ...withoutDraft(),
    targetQuantity: target,
    invoicedQuantity: issued,
    allocations: ids.map((warehouseId) => ({
      warehouseId,
      onHand: warehouseId === assigned ? stock : 0,
      reserved: warehouseId === assigned ? draft : 0,
      available: warehouseId === assigned ? stock - draft : 0,
      draft: warehouseId === assigned ? draft : 0,
      committed: 0,
      shipped: 0,
    })),
  });
  it.each(ids)('defaults to actual assigned warehouse %s', (id) => {
    const i = three(id),
      f = initial(i);
    expect(f.choice).toBe(id);
    expect(validate(i, f).input?.allocations).toEqual([
      { warehouseId: id, quantity: 8 },
    ]);
    expect(Object.keys(f.quantities)).toEqual(ids);
  });
  it.each(ids)('preserves existing draft on %s', (id) => {
    const i = three(id, 8, 30, 3);
    const f = initial(i);
    expect(f.choice).toBe(id);
    expect(f.quantities[id]).toBe('3');
    expect(validate(i, f).input?.allocations).toEqual([
      { warehouseId: id, quantity: 3 },
    ]);
  });
  it('does not fabricate split when only regional has capacity', () => {
    const i = three('regional');
    const f = initial(i);
    expect(choose(i, f, 'split').choice).toBe('none');
    expect(validate(i, { ...f, choice: 'split' }).error).toBeTruthy();
  });
  it('rejects wrong profile store', () => {
    const i = three('fast');
    const f = initial(i);
    expect(
      validate(i, {
        ...f,
        choice: 'main',
        quantities: { ...f.quantities, main: '1' },
      }).error,
    ).toBeTruthy();
  });
  it('rejects zero-capacity store', () => {
    const i = three('long');
    const f = initial(i);
    expect(choose(i, f, 'fast').choice).toBe('none');
    expect(
      validate(i, {
        ...f,
        choice: 'fast',
        quantities: { fast: '8', regional: '0', long: '0' },
      }).error,
    ).toBeTruthy();
  });
  it('partial long reserve bounded by stock', () => {
    const i = three('long', 40, 30);
    expect(validate(i, initial(i)).input?.allocations).toEqual([
      { warehouseId: 'long', quantity: 30 },
    ]);
  });
  it('empty stock gives no selected warehouse', () => {
    const i = three('regional', 8, 0);
    expect(initial(i).choice).toBe('none');
  });
  it('release regional sends zero allocations, same target', () => {
    const i = three('regional', 8, 30, 8);
    expect(validate(i, choose(i, initial(i), 'none')).input).toEqual({
      targetQuantity: 8,
      excluded: false,
      allocations: [],
    });
  });
  it('rejects missing profile quantity', () => {
    const i = three('fast');
    expect(
      validate(i, { ...initial(i), quantities: { fast: '8' } }).error,
    ).toBeTruthy();
  });
  it('cannot re-reserve committed units', () => {
    const i = three('regional', 8, 30, 0, 7);
    expect(validate(i, initial(i)).input?.allocations).toEqual([
      { warehouseId: 'regional', quantity: 1 },
    ]);
  });
  it('does not re-include historical exclusion without positive reserve', () => {
    const i = { ...three('long'), excluded: true };
    expect(initial(i).choice).toBe('none');
    expect(validate(i, initial(i)).input?.excluded).toBe(true);
    expect(validate(i, choose(i, initial(i), 'long')).input?.excluded).toBe(
      false,
    );
  });
});
