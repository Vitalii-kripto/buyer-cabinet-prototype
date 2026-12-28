import source from './data/order.json';
import type { Document, Item, WarehouseId } from './types';

export function sourceEta(productId: number): string | null {
  return (
    source.items.find((item) => item.id === productId)?.shippingEta ?? null
  );
}
export function offerEta(productId: number): string {
  return (
    sourceEta(productId) ??
    (productId === 10 ? '10 рабочих дней после оплаты' : '')
  );
}
export function offerLead(productId: number): number {
  const term = offerEta(productId);
  const match = /^(?:\d+-)?(\d+) рабочих (?:дня|дней) после оплаты$/.exec(term);
  return match ? Number(match[1]) : 0;
}
export function documentTerms(document: Document): string[] {
  return [...new Set(document.lines.map((line) => line.shippingEta))];
}
export function allocationTerms(
  item: Item,
  warehouseId: WarehouseId,
  documents: readonly Document[],
): string[] {
  const stock = item.allocations.find((a) => a.warehouseId === warehouseId);
  if (!stock) return [];
  const terms: string[] = [];
  if (stock.draft > 0) {
    const term = offerEta(item.id);
    if (term) terms.push(term);
  }
  for (const document of documents) {
    if (document.stage === 'cancelled') continue;
    for (const line of document.lines) {
      if (line.id === item.id && line.warehouseId === warehouseId)
        terms.push(line.shippingEta);
    }
  }
  return [...new Set(terms)];
}
export function maxDocumentLead(document: Document): number {
  return Math.max(0, ...document.lines.map((line) => line.leadBusinessDays));
}
