import type { Item, Movement, StockView, Warehouse } from '../api';

export type StockDisclosure = {
  warehouse: Warehouse;
  stock: StockView;
  hasMovement: boolean;
};

export function significantStock(
  item: Pick<Item, 'id' | 'allocations'>,
  warehouses: readonly Warehouse[],
  movements: readonly Pick<Movement, 'productId' | 'warehouseId'>[],
): StockDisclosure[] {
  const moved = new Set(
    movements.filter((m) => m.productId === item.id).map((m) => m.warehouseId),
  );
  const entries = warehouses.flatMap((warehouse) => {
    const stock = item.allocations.find((a) => a.warehouseId === warehouse.id);
    if (!stock) return [];
    const hasMovement = moved.has(warehouse.id);
    if (
      !hasMovement &&
      [
        stock.onHand,
        stock.reserved,
        stock.available,
        stock.draft,
        stock.committed,
        stock.shipped,
      ].every((value) => value === 0)
    )
      return [];
    return [{ warehouse, stock, hasMovement }];
  });
  // Prefer current allocation, then stock, then historical activity.
  // Ties retain the order of the actual warehouse profile.
  const priority = ({ stock }: StockDisclosure) =>
    stock.draft > 0 || stock.committed > 0 || stock.reserved > 0
      ? 0
      : stock.available > 0 || stock.onHand > 0
        ? 1
        : 2;
  return entries.sort((a, b) => priority(a) - priority(b));
}
