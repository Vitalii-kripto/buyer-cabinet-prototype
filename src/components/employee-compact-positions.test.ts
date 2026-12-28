import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  Item,
  Product,
  Warehouse,
  StockView,
  Movement,
  Document,
} from '../api';
import EmployeeCompactPositions, {
  compactClientName,
  compactStock,
  compactStatus,
} from './EmployeeCompactPositions';

const warehouses: Warehouse[] = [
  { id: 'main', name: 'Основной склад', leadBusinessDays: 1 },
  { id: 'remote', name: 'Удалённый склад', leadBusinessDays: 5 },
];
const product: Product = {
  id: 1,
  clientName: 'Труба НПВХ для наружной канализации SN4 Ду110, 3 м',
  requestedQuantity: 8,
  supplierName: 'Труба ПВХ Sinikon DN110×3,2 SN4, 3000 мм',
  supplierSku: 'SKU-01',
  unit: 'шт.',
  unitPriceKopecks: 203800,
  syntheticOffer: false,
};
const stock = (
  id: StockView['warehouseId'],
  q: number,
  draft = 0,
  committed = 0,
  shipped = 0,
): StockView => ({
  warehouseId: id,
  onHand: q,
  reserved: draft + committed,
  available: q - draft - committed,
  draft,
  committed,
  shipped,
});
const item = (): Item => ({
  id: 1,
  sourceId: 1,
  clientName: product.clientName,
  requestedQuantity: 8,
  targetQuantity: 8,
  quantity: 8,
  unit: 'шт.',
  supplierName: product.supplierName,
  supplierSku: product.supplierSku,
  unitPriceKopecks: 203800,
  lineTotalKopecks: 1630400,
  status: 'matched',
  excluded: false,
  selectedQuantity: 8,
  reservedQuantity: 8,
  invoicedQuantity: 0,
  paidQuantity: 0,
  shippedQuantity: 0,
  remainingQuantity: 8,
  unselectedQuantity: 0,
  allocations: [stock('main', 60, 8), stock('remote', 25)],
  shippingEta: 'Основной склад: 2-3 рабочих дня после оплаты',
});
const render = (i: Item, p: Product = product) =>
  renderToStaticMarkup(
    createElement(EmployeeCompactPositions, {
      items: [i],
      catalogue: [p],
      warehouses,
      renderActions: () => createElement('button', null, 'Распределить'),
    }),
  );
describe('compact employee product rows', () => {
  it('shows only active group in main and keeps actual alternatives in details', () => {
    const i = item(),
      m = compactStock(i, warehouses, [], []);
    expect(m.mode).toBe('active');
    expect(m.primary.map((g) => g.warehouse.id)).toEqual(['main']);
    expect(m.details.map((g) => g.warehouse.id)).toEqual(['main', 'remote']);
  });
  it('does not discard split allocations and differentiates shipped history from active', () => {
    const i = item();
    i.allocations = [stock('main', 60, 5), stock('remote', 25, 3)];
    expect(
      compactStock(i, warehouses, [], []).primary.map((g) => g.warehouse.id),
    ).toEqual(['main', 'remote']);
    i.allocations = [stock('main', 52, 0, 0, 8), stock('remote', 25)];
    const m = compactStock(i, warehouses, [], []);
    expect(m.mode).toBe('shipped');
    expect(m.primary.map((g) => g.warehouse.id)).toEqual(['main']);
  });
  it('potential warehouse is not active and missing prices/amounts remain distinct', () => {
    const i = item();
    Object.assign(i, {
      id: 10,
      sourceId: 10,
      clientName: 'Тройник DN160/110 45°',
      supplierName: null,
      supplierSku: null,
      unitPriceKopecks: null,
      lineTotalKopecks: null,
      status: 'pending',
      selectedQuantity: 0,
      reservedQuantity: 0,
      unselectedQuantity: 4,
      targetQuantity: 4,
      requestedQuantity: 4,
      quantity: 4,
      remainingQuantity: 4,
      shippingEta: null,
      allocations: [stock('main', 0), stock('remote', 30)],
    });
    const p = {
      ...product,
      id: 10,
      syntheticOffer: true,
      supplierName: 'Учебное предложение',
      unitPriceKopecks: 125000,
    };
    const m = compactStock(i, warehouses, [], []);
    expect(m.mode).toBe('available');
    expect(m.primary.map((g) => g.warehouse.id)).toEqual(['remote']);
    expect(m.omitted).toBe(1);
    const html = render(i, p);
    expect(html).toContain('Возможный склад');
    expect(html).toContain('10 рабочих дней после оплаты (учебный срок)');
    expect(html).toContain('Цена каталога / ед.');
    expect(html).toContain('<dt>Сумма</dt><dd>—</dd>');
  });
  it('zero stock with actual movements remains available in details', () => {
    const i = item();
    i.allocations = [stock('main', 0), stock('remote', 25)];
    const movement = { productId: 1, warehouseId: 'main' } as Movement;
    expect(
      compactStock(i, warehouses, [], []).details.map((g) => g.warehouse.id),
    ).toEqual(['remote']);
    expect(
      compactStock(i, warehouses, [], [movement]).details.map(
        (g) => g.warehouse.id,
      ),
    ).toEqual(['remote', 'main']);
  });
  it('preserves exact persisted document terms per warehouse, including combined invoice lines', () => {
    const i = item();
    i.allocations = [stock('main', 60, 0, 5), stock('remote', 25, 0, 3)];
    const d = {
      warehouseId: null,
      stage: 'invoiced',
      lines: [
        {
          id: 1,
          warehouseId: 'main',
          shippingEta: '2-3 рабочих дня после оплаты',
        },
        {
          id: 1,
          warehouseId: 'remote',
          shippingEta: '5 рабочих дней после оплаты',
        },
      ],
    } as Document;
    const m = compactStock(i, warehouses, [d], []);
    expect(m.primary.map((g) => g.terms)).toEqual([
      ['2-3 рабочих дня после оплаты'],
      ['5 рабочих дней после оплаты'],
    ]);
  });
  it('collapsed DOM contains exactly requested fields and both actions, no stock ledger', () => {
    const html = render(item());
    for (const label of [
      'Предложение поставщика',
      'Артикул',
      'Цена за единицу',
      'В заявке',
      'В резерве',
      'Активный склад',
      'Срок отгрузки',
      'Сумма',
      'Статус',
      'Распределить',
      'Подробнее',
    ])
      expect(html).toContain(label);
    for (const label of [
      'На складе',
      'Зарезервировано',
      'Свободно',
      'До счёта',
      'По счетам',
      'Осталось отгрузить',
      'Запрошено',
    ])
      expect(html).not.toContain(label);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Труба НПВХ SN4 Ду110, 3 м');
    expect(html).toContain('title="' + product.clientName + '"');
  });
  it('accurate compact status without pretending partially fulfilled is complete', () => {
    const i = item();
    expect(compactStatus(i)).toBe('Подобрано');
    i.invoicedQuantity = 4;
    expect(compactStatus(i)).toBe('Частично в счёте');
    i.paidQuantity = 4;
    expect(compactStatus(i)).toBe('Частично оплачено');
    i.shippedQuantity = 4;
    i.remainingQuantity = 4;
    expect(compactStatus(i)).toBe('Частично отгружено');
    i.shippedQuantity = 8;
    i.remainingQuantity = 0;
    expect(compactStatus(i)).toBe('Товар отгружен');
    expect(compactClientName(i)).toBe('Труба НПВХ SN4 Ду110, 3 м');
    i.clientName = 'Другая спецификация';
    expect(compactClientName(i)).toBe('Другая спецификация');
  });
});
