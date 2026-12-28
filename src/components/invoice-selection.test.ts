import { describe, it, expect } from 'vitest';
import type { Item, Product, Warehouse, Document, WarehouseId } from '../api';
import source from '../data/order.json';
import {
  invoiceRows,
  invoiceSelection,
  occupiedWarehouse,
} from './invoice-selection';

const warehouses: Warehouse[] = [
  { id: 'fast', name: 'Основной склад', leadBusinessDays: 3 },
  { id: 'regional', name: 'Региональный склад', leadBusinessDays: 7 },
  { id: 'long', name: 'Удалённый склад', leadBusinessDays: 10 },
];
const catalogue: Product[] = source.items.map((i) => ({
  id: i.id,
  clientName: i.clientName,
  requestedQuantity: i.quantity,
  supplierName: i.supplierName ?? 'Тройник',
  supplierSku: i.supplierSku ?? 'DEMO-010',
  unit: i.unit,
  unitPriceKopecks: i.unitPriceKopecks ?? 125000,
  syntheticOffer: i.id === 10,
}));
const group = (id: number): WarehouseId =>
  id <= 7 ? 'fast' : id <= 9 ? 'regional' : 'long';
function row(p: Product, draft: number): Item {
  return {
    id: p.id,
    sourceId: p.id,
    clientName: p.clientName,
    requestedQuantity: p.requestedQuantity,
    targetQuantity: p.requestedQuantity,
    quantity: p.requestedQuantity,
    unit: p.unit,
    supplierName: draft ? p.supplierName : null,
    supplierSku: draft ? p.supplierSku : null,
    unitPriceKopecks: draft ? p.unitPriceKopecks : null,
    lineTotalKopecks: draft ? p.unitPriceKopecks * draft : null,
    status: draft ? 'matched' : 'pending',
    excluded: false,
    selectedQuantity: draft,
    reservedQuantity: draft,
    invoicedQuantity: 0,
    paidQuantity: 0,
    shippedQuantity: 0,
    remainingQuantity: p.requestedQuantity,
    unselectedQuantity: p.requestedQuantity - draft,
    shippingEta: null,
    allocations: warehouses.map((w) => ({
      warehouseId: w.id,
      onHand: w.id === group(p.id) ? 100 : 0,
      reserved: w.id === group(p.id) ? draft : 0,
      available: w.id === group(p.id) ? 100 - draft : 0,
      draft: w.id === group(p.id) ? draft : 0,
      committed: 0,
      shipped: 0,
    })),
  };
}
const base = {
  warehouses,
  catalogue,
  documents: [] as Document[],
  view: { items: catalogue.map((p) => row(p, p.requestedQuantity)) },
};
const fields = {
  documentId: '00000000-0000-4000-8000-000000000001',
  number: 'DEMO',
  filename: 'invoice-demo.pdf',
  url: '/api/v3/demo',
  revision: 2,
  issuedAt: '2026-12-28T09:00:00Z',
  paidAt: null,
  preparingAt: null,
  shippedAt: null,
  cancelledAt: null,
  plannedDate: null,
  totalKopecks: 0,
  sha256: 'a'.repeat(64),
  lines: [],
};
const legacy = (
  warehouseId: WarehouseId,
  stage: 'invoiced' | 'shipped' | 'cancelled',
): Document => ({ ...fields, warehouseId, stage });
const combined: Document = {
  ...fields,
  warehouseId: null,
  stage: 'partially_shipped',
  parts: [
    {
      warehouseId: 'fast',
      stage: 'shipped',
      paidAt: null,
      preparingAt: null,
      shippedAt: null,
      cancelledAt: null,
      plannedDate: null,
      totalKopecks: 0,
    },
    {
      warehouseId: 'regional',
      stage: 'paid',
      paidAt: null,
      preparingAt: null,
      shippedAt: null,
      cancelledAt: null,
      plannedDate: null,
      totalKopecks: 0,
    },
  ],
};
describe('selected invoice draft', () => {
  it('calculates all ten source-backed rows in exact profile order', () => {
    const rows = invoiceRows(base);
    expect(rows.map((r) => r.key)).toEqual([
      'fast:1',
      'fast:2',
      'fast:3',
      'fast:4',
      'fast:5',
      'fast:6',
      'fast:7',
      'regional:8',
      'regional:9',
      'long:10',
    ]);
    expect(invoiceSelection(rows, new Set(rows.map((r) => r.key))).total).toBe(
      13678600,
    );
    expect(rows.map((r) => r.term)).toEqual([
      ...Array(7).fill('2-3 рабочих дня после оплаты'),
      ...Array(2).fill('5-7 рабочих дней после оплаты'),
      '10 рабочих дней после оплаты',
    ]);
  });
  it('initial nine exclude unreserved pending tenth', () => {
    const rows = invoiceRows({
      ...base,
      view: {
        items: base.view.items.map((i) =>
          i.id === 10 ? row(catalogue[9], 0) : i,
        ),
      },
    });
    expect(rows).toHaveLength(9);
    expect(invoiceSelection(rows, new Set(rows.map((r) => r.key))).total).toBe(
      13178600,
    );
  });
  it('calculates each exact group', () => {
    const rows = invoiceRows(base);
    expect(
      ['fast', 'regional', 'long'].map(
        (w) =>
          invoiceSelection(
            rows,
            new Set(rows.filter((r) => r.warehouseId === w).map((r) => r.key)),
          ).total,
      ),
    ).toEqual([6584400, 6594200, 500000]);
  });
  it('arbitrary subset sends keys only in profile order', () => {
    const r = invoiceSelection(
      invoiceRows(base),
      new Set(['long:10', 'fast:1']),
    );
    expect(r.items).toEqual([
      { productId: 1, warehouseId: 'fast' },
      { productId: 10, warehouseId: 'long' },
    ]);
    expect(r.total).toBe(2130400);
    expect(r.valid).toBe(true);
  });
  it('rejects empty or unknown selection', () => {
    const rows = invoiceRows(base);
    expect(invoiceSelection(rows, new Set()).valid).toBe(false);
    expect(invoiceSelection(rows, new Set(['remote:1'])).valid).toBe(false);
  });
  it('legacy active document blocks same store only', () => {
    const rows = invoiceRows({
      ...base,
      documents: [legacy('fast', 'invoiced')],
    });
    expect(rows.filter((r) => r.reason)).toHaveLength(7);
    expect(invoiceSelection(rows, new Set(['fast:1'])).valid).toBe(false);
    expect(invoiceSelection(rows, new Set(['regional:8'])).valid).toBe(true);
  });
  it('shipped and cancelled old docs do not occupy stores', () => {
    expect(
      occupiedWarehouse(
        [legacy('fast', 'shipped'), legacy('fast', 'cancelled')],
        'fast',
      ),
    ).toBe(false);
  });
  it('combined occupancy depends on part, not parent', () => {
    const rows = invoiceRows({ ...base, documents: [combined] });
    expect(rows.filter((r) => r.reason).map((r) => r.key)).toEqual([
      'regional:8',
      'regional:9',
    ]);
    expect(occupiedWarehouse([combined], 'fast')).toBe(false);
    expect(occupiedWarehouse([combined], 'regional')).toBe(true);
  });
  it('same legacy product on two warehouses remains two distinct keys', () => {
    const p = catalogue[0];
    const i = row(p, 8);
    i.allocations = [
      {
        warehouseId: 'main',
        onHand: 60,
        reserved: 5,
        available: 55,
        draft: 5,
        committed: 0,
        shipped: 0,
      },
      {
        warehouseId: 'remote',
        onHand: 25,
        reserved: 3,
        available: 22,
        draft: 3,
        committed: 0,
        shipped: 0,
      },
    ];
    const rows = invoiceRows({
      warehouses: [
        { id: 'main', name: 'Основной склад', leadBusinessDays: 1 },
        { id: 'remote', name: 'Удалённый склад', leadBusinessDays: 5 },
      ],
      catalogue,
      documents: [],
      view: { items: [i] },
    });
    expect(rows.map((r) => r.key)).toEqual(['main:1', 'remote:1']);
    const selected = invoiceSelection(rows, new Set(['main:1', 'remote:1']));
    expect(selected.valid).toBe(true);
    expect(selected.total).toBe(1630400);
  });
  it('missing product data cannot become zero-price eligible row', () => {
    const rows = invoiceRows({ ...base, catalogue: catalogue.slice(1) });
    expect(rows[0].total).toBeNull();
    expect(rows[0].reason).toBeTruthy();
    expect(invoiceSelection(rows, new Set(['fast:1'])).valid).toBe(false);
  });
  it('duplicate keys and unsafe sum rejected', () => {
    const rows = invoiceRows(base);
    expect(
      invoiceSelection([rows[0], rows[0]], new Set(['fast:1'])).valid,
    ).toBe(false);
    expect(
      invoiceSelection(
        [
          { ...rows[0], total: Number.MAX_SAFE_INTEGER },
          { ...rows[1], total: 1 },
        ],
        new Set([rows[0].key, rows[1].key]),
      ).valid,
    ).toBe(false);
  });
});
