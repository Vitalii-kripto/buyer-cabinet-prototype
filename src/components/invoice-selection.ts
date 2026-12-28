import type { Snapshot, WarehouseId } from '../api';
import { warehouseOccupied } from '../types';
export { warehouseOccupied as occupiedWarehouse } from '../types';
import { offerEta } from '../delivery-terms';

export type InvoiceKey = { productId: number; warehouseId: WarehouseId };
export type InvoiceRow = InvoiceKey & {
  key: string;
  name: string;
  sku: string;
  quantity: number;
  unit: string;
  price: number | null;
  total: number | null;
  term: string;
  reason: string | null;
};
export function invoiceRows(
  snapshot: Pick<Snapshot, 'warehouses' | 'documents' | 'catalogue'> & {
    view: Pick<Snapshot['view'], 'items'>;
  },
): InvoiceRow[] {
  return snapshot.warehouses.flatMap((w) => {
    const occupied = warehouseOccupied(snapshot.documents, w.id);
    return snapshot.view.items
      .slice()
      .sort((a, b) => a.id - b.id)
      .flatMap((i) => {
        const stock = i.allocations.find((a) => a.warehouseId === w.id);
        if (!stock || stock.draft <= 0) return [];
        const product = snapshot.catalogue.find((p) => p.id === i.id);
        const price = product?.unitPriceKopecks ?? null;
        const term = offerEta(i.id);
        const amount = price === null ? null : price * stock.draft;
        const valid =
          product &&
          term &&
          amount !== null &&
          Number.isSafeInteger(amount) &&
          amount >= 0;
        return [
          {
            key: w.id + ':' + i.id,
            productId: i.id,
            warehouseId: w.id,
            name: product?.supplierName ?? i.clientName,
            sku: product?.supplierSku ?? '—',
            quantity: stock.draft,
            unit: i.unit,
            price,
            total: valid ? amount : null,
            term,
            reason: occupied
              ? 'Есть незавершённая партия этого склада. Завершите или отзовите её.'
              : !valid
                ? 'Не удалось подтвердить данные товара.'
                : null,
          },
        ];
      });
  });
}
export function invoiceSelection(
  rows: readonly InvoiceRow[],
  keys: ReadonlySet<string>,
) {
  const selected = rows.filter(
    (r) => keys.has(r.key) && r.reason === null && r.total !== null,
  );
  const total = selected.reduce((sum, r) => sum + (r.total ?? 0), 0);
  const items: InvoiceKey[] = selected.map(({ productId, warehouseId }) => ({
    productId,
    warehouseId,
  }));
  return {
    selected,
    items,
    total,
    valid:
      selected.length > 0 &&
      selected.length === keys.size &&
      new Set(selected.map((r) => r.key)).size === selected.length &&
      Number.isSafeInteger(total),
  };
}
