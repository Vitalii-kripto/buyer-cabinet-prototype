import { z } from 'zod';
import { offerEta, offerLead, allocationTerms } from './delivery-terms';
export const stageIds = [
  'received',
  'matching',
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
const stageSchema = z.enum(stageIds);
export type Stage = z.infer<typeof stageSchema>;
export const stageLabels: Record<Stage, string> = {
  received: 'Заявка получена',
  matching: 'Подбираем товары',
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
};
const text = z.string().min(1),
  count = z.number().int().nonnegative(),
  positive = z.number().int().positive(),
  at = z.iso.datetime({ offset: true }),
  sha = z.string().regex(/^[a-f0-9]{64}$/);
const warehouseId = z.enum(['main', 'remote', 'fast', 'regional', 'long']);
export type WarehouseId = z.infer<typeof warehouseId>;
export type BatchAction = 'pay' | 'prepare' | 'ship' | 'cancel';
export type SelectionInput = {
  targetQuantity: number;
  excluded: boolean;
  allocations: { warehouseId: WarehouseId; quantity: number }[];
};
const warehouse = z.strictObject({
  id: warehouseId,
  name: text,
  leadBusinessDays: positive,
});
export type Warehouse = z.infer<typeof warehouse>;
const product = z.strictObject({
  id: positive,
  clientName: text,
  requestedQuantity: positive,
  supplierName: text,
  supplierSku: text,
  unit: text,
  unitPriceKopecks: count,
  syntheticOffer: z.boolean(),
});
export type Product = z.infer<typeof product>;
const stock = z.strictObject({
  warehouseId,
  onHand: count,
  reserved: count,
  available: count,
  draft: count,
  committed: count,
  shipped: count,
});
export type StockView = z.infer<typeof stock>;
const item = z.strictObject({
  id: positive,
  sourceId: positive,
  clientName: text,
  requestedQuantity: positive,
  targetQuantity: positive.max(1000000),
  quantity: positive,
  unit: text,
  supplierName: text.nullable(),
  supplierSku: text.nullable(),
  unitPriceKopecks: count.nullable(),
  lineTotalKopecks: count.nullable(),
  status: z.enum(['pending', 'matched', 'excluded']),
  excluded: z.boolean(),
  selectedQuantity: count,
  reservedQuantity: count,
  invoicedQuantity: count,
  paidQuantity: count,
  shippedQuantity: count,
  remainingQuantity: count,
  unselectedQuantity: count,
  allocations: z.array(stock).min(2).max(3),
  shippingEta: text.nullable(),
});
export type Item = z.infer<typeof item>;
const line = z.strictObject({
  id: positive,
  clientName: text,
  supplierName: text,
  supplierSku: text,
  quantity: positive,
  unit: text,
  unitPriceKopecks: count,
  lineTotalKopecks: count,
  shippingEta: text,
  warehouseId,
  leadBusinessDays: positive,
});
const batchStage = z.enum([
  'invoiced',
  'paid',
  'preparing',
  'shipped',
  'cancelled',
]);
const batch = z.strictObject({
  documentId: z.uuid(),
  number: text,
  filename: z.string().regex(/^invoice-[A-Za-z0-9-]+\.pdf$/),
  url: z.string(),
  warehouseId,
  stage: batchStage,
  revision: positive,
  issuedAt: at,
  paidAt: at.nullable(),
  preparingAt: at.nullable(),
  shippedAt: at.nullable(),
  cancelledAt: at.nullable(),
  plannedDate: z.iso.date().nullable(),
  totalKopecks: count,
  sha256: sha,
  lines: z.array(line).min(1).max(10),
});
export type LegacyDocument = z.infer<typeof batch>;
const partSchema = z.strictObject({
  warehouseId,
  stage: batchStage,
  paidAt: at.nullable(),
  preparingAt: at.nullable(),
  shippedAt: at.nullable(),
  cancelledAt: at.nullable(),
  plannedDate: z.iso.date().nullable(),
  totalKopecks: count,
});
export type FulfillmentPart = z.infer<typeof partSchema>;
const selectedDocumentSchema = batch.extend({
  warehouseId: z.null(),
  stage: z.enum([
    'invoiced',
    'paid',
    'preparing',
    'partially_shipped',
    'shipped',
    'cancelled',
  ]),
  lines: z.array(line).min(1).max(30),
  parts: z.array(partSchema).min(1).max(3),
});
export type SelectedDocument = z.infer<typeof selectedDocumentSchema>;
const documentSchema = z.union([batch, selectedDocumentSchema]);
export type Document = z.infer<typeof documentSchema>;
export type InvoiceSelectionItem = {
  productId: number;
  warehouseId: WarehouseId;
};
export function documentParts(d: Document): FulfillmentPart[] {
  return d.warehouseId === null
    ? d.parts
    : [
        {
          warehouseId: d.warehouseId,
          stage: d.stage,
          paidAt: d.paidAt,
          preparingAt: d.preparingAt,
          shippedAt: d.shippedAt,
          cancelledAt: d.cancelledAt,
          plannedDate: d.plannedDate,
          totalKopecks: d.totalKopecks,
        },
      ];
}
export function warehouseOccupied(
  documents: readonly Document[],
  id: WarehouseId,
): boolean {
  return documents.some((d) =>
    documentParts(d).some(
      (p) =>
        p.warehouseId === id &&
        ['invoiced', 'paid', 'preparing'].includes(p.stage),
    ),
  );
}
const balances = z.strictObject({
  onHand: count,
  reserved: count,
  draft: count,
  available: count,
});
const movement = z.strictObject({
  id: z.uuid(),
  productId: positive,
  warehouseId,
  revision: count,
  at,
  type: z.enum(['reserve', 'release', 'commit', 'ship', 'reset_release']),
  quantity: positive,
  before: balances,
  after: balances,
  documentId: z.uuid().nullable(),
});
export type Movement = z.infer<typeof movement>;
const selectionEvent = z.strictObject({
  targetQuantity: positive,
  excluded: z.boolean(),
  allocations: z
    .array(z.strictObject({ warehouseId, quantity: count }))
    .min(2)
    .max(3),
});
const ebase = { revision: count, stage: stageSchema, at };
const actionDetails = z.strictObject({
  documentId: z.uuid(),
  warehouseId,
  from: batchStage,
  to: batchStage,
  totalKopecks: count,
});
const event = z.discriminatedUnion('type', [
  z.strictObject({
    ...ebase,
    type: z.literal('created'),
    details: z.strictObject({ initialStage: z.enum(['received', 'matching']) }),
  }),
  z.strictObject({
    ...ebase,
    type: z.literal('selection_started'),
    details: z.strictObject({ productIds: z.array(positive) }),
  }),
  z.strictObject({
    ...ebase,
    type: z.literal('selection_changed'),
    details: z.strictObject({
      productId: positive,
      before: selectionEvent,
      after: selectionEvent,
    }),
  }),
  z.strictObject({
    ...ebase,
    type: z.literal('invoice_issued'),
    details: z.strictObject({
      documentId: z.uuid(),
      warehouseId,
      number: text,
      totalKopecks: count,
      lines: z.array(line).min(1),
    }),
  }),
  ...(
    [
      'payment_recorded',
      'preparation_started',
      'shipment_recorded',
      'invoice_cancelled',
    ] as const
  ).map((type) =>
    z.strictObject({ ...ebase, type: z.literal(type), details: actionDetails }),
  ),
  z.strictObject({
    ...ebase,
    type: z.literal('selected_invoice_issued'),
    details: z.strictObject({
      documentId: z.uuid(),
      number: text,
      totalKopecks: count,
      lines: z.array(line).min(1).max(30),
      warehouseIds: z.array(warehouseId).min(1).max(3),
    }),
  }),
  ...(['selected_payment_recorded', 'selected_invoice_cancelled'] as const).map(
    (type) =>
      z.strictObject({
        ...ebase,
        type: z.literal(type),
        details: z.strictObject({
          documentId: z.uuid(),
          warehouseIds: z.array(warehouseId).min(1).max(3),
          totalKopecks: count,
        }),
      }),
  ),
  ...(
    ['selected_preparation_started', 'selected_shipment_recorded'] as const
  ).map((type) =>
    z.strictObject({ ...ebase, type: z.literal(type), details: actionDetails }),
  ),
  z.strictObject({
    ...ebase,
    type: z.literal('workspace_reset'),
    details: z.strictObject({ replacementCreated: z.literal(true) }),
  }),
]);
export type HistoryEntry = z.infer<typeof event>;
const payer = z.strictObject({
  name: text,
  inn: z.string().regex(/^\d{10}$/),
  kpp: z.string().regex(/^\d{9}$/),
  address: text,
  email: z.email(),
  isFictional: z.literal(true),
  note: text,
});
const summary = z.strictObject({
  items: z.array(item).length(10),
  matched: count,
  pending: count,
  excluded: count,
  count: count,
  totalKopecks: count.nullable(),
  selectedKopecks: count,
  reservedKopecks: count,
  invoicedKopecks: count,
  paidKopecks: count,
  shippedKopecks: count,
  selectedQuantity: count,
  reservedQuantity: count,
  invoicedQuantity: count,
  paidQuantity: count,
  shippedQuantity: count,
  fulfilledPositions: count,
  complete: z.boolean(),
  partial: z.boolean(),
  statusLabel: text,
  invoiceAvailable: z.boolean(),
});
const kinds = ['selected', 'reserved', 'invoiced', 'paid', 'shipped'] as const;
const activeStages = ['invoiced', 'paid', 'preparing'];
export function plannedDate(paidAt: string, days: number) {
  const d = new Date(paidAt);
  while (days > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days--;
  }
  return d.toISOString().slice(0, 10);
}
const seeds = [
  [60, 25],
  [120, 80],
  [100, 50],
  [80, 40],
  [40, 25],
  [100, 60],
  [80, 40],
  [40, 20],
  [15, 10],
  [0, 30],
];
const definitions: Record<
  WarehouseId,
  { name: string; leadBusinessDays: number }
> = {
  main: { name: 'Основной склад', leadBusinessDays: 1 },
  remote: { name: 'Удалённый склад', leadBusinessDays: 5 },
  fast: { name: 'Основной склад', leadBusinessDays: 3 },
  regional: { name: 'Региональный склад', leadBusinessDays: 7 },
  long: { name: 'Удалённый склад', leadBusinessDays: 10 },
};
const legacyIds: readonly WarehouseId[] = ['main', 'remote'];
const currentIds: readonly WarehouseId[] = ['fast', 'regional', 'long'];
export function assignedWarehouse(productId: number): WarehouseId | null {
  return productId >= 1 && productId <= 7
    ? 'fast'
    : productId >= 8 && productId <= 9
      ? 'regional'
      : productId === 10
        ? 'long'
        : null;
}
function seedFor(productId: number, id: WarehouseId): number {
  const seed = seeds[productId - 1];
  if (!seed) return -1;
  if (id === 'main') return seed[0];
  if (id === 'remote') return seed[1];
  return assignedWarehouse(productId) === id ? seed[0] + seed[1] : 0;
}
function exactIds(
  actual: readonly WarehouseId[],
  expected: readonly WarehouseId[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((id, i) => id === expected[i])
  );
}
export const snapshotSchema = z
  .strictObject({
    sessionId: z.uuid(),
    orderNumber: text,
    payer,
    stage: stageSchema,
    revision: count,
    expiresAt: at,
    endedAt: at.nullable(),
    warehouses: z.array(warehouse).min(2).max(3),
    catalogue: z.array(product).length(10),
    documents: z.array(documentSchema),
    invoiceSelectionAvailable: z.boolean().optional(),
    view: summary,
    history: z.array(event).min(1),
    movements: z.array(movement),
  })
  .superRefine((s, ctx) => {
    const fail = () =>
      ctx.addIssue({
        code: 'custom',
        message: 'Inconsistent warehouse snapshot',
      });
    const v = s.view,
      ended = s.endedAt !== null;
    const products = new Map(s.catalogue.map((p) => [p.id, p])),
      stores = new Map(s.warehouses.map((w) => [w.id, w]));
    const profile = s.warehouses.map((w) => w.id);
    const isLegacy = exactIds(profile, legacyIds),
      isCurrent = exactIds(profile, currentIds);
    if (!isLegacy && !isCurrent) {
      fail();
      return;
    }
    if (
      products.size !== 10 ||
      s.warehouses.some(
        (w) =>
          w.name !== definitions[w.id].name ||
          w.leadBusinessDays !== definitions[w.id].leadBusinessDays,
      ) ||
      s.catalogue.some(
        (p, i) => p.id !== i + 1 || p.syntheticOffer !== (p.id === 10),
      )
    )
      fail();
    const docs = new Map(s.documents.map((d) => [d.documentId, d]));
    if (
      docs.size !== s.documents.length ||
      new Set(s.documents.map((d) => d.number)).size !== s.documents.length
    )
      fail();
    const sumMap = new Map<
      string,
      { invoiced: number; paid: number; shipped: number; committed: number }
    >();
    const totals = (id: number, w: WarehouseId) => {
      const k = id + ':' + w;
      if (!sumMap.has(k))
        sumMap.set(k, { invoiced: 0, paid: 0, shipped: 0, committed: 0 });
      return sumMap.get(k)!;
    };
    let hasCurrentDocuments = false;
    for (const d of s.documents) {
      const selected = d.warehouseId === null,
        parts = documentParts(d),
        partIds = parts.map((p) => p.warehouseId);
      const expectedIds = profile.filter((w) =>
        d.lines.some((l) => l.warehouseId === w),
      );
      if (
        !exactIds(partIds, expectedIds) ||
        (!selected && parts.length !== 1) ||
        (selected && !s.invoiceSelectionAvailable)
      )
        fail();
      const legacyLead = d.warehouseId === 'main' ? 1 : 5;
      const legacy =
        !selected &&
        isLegacy &&
        d.lines.every(
          (l) =>
            l.leadBusinessDays === legacyLead &&
            l.shippingEta === `${legacyLead} раб. дн. после оплаты`,
        );
      const current = d.lines.every(
        (l) =>
          offerLead(l.id) > 0 &&
          l.leadBusinessDays === offerLead(l.id) &&
          l.shippingEta === offerEta(l.id),
      );
      if (current) hasCurrentDocuments = true;
      const keys = d.lines.map((l) => l.warehouseId + ':' + l.id);
      if (
        (!legacy && !current) ||
        new Set(keys).size !== keys.length ||
        (selected &&
          d.lines.some(
            (l, i) =>
              i > 0 &&
              (profile.indexOf(l.warehouseId) <
                profile.indexOf(d.lines[i - 1].warehouseId) ||
                (l.warehouseId === d.lines[i - 1].warehouseId &&
                  l.id <= d.lines[i - 1].id)),
          ))
      )
        fail();
      const cancelled = d.stage === 'cancelled';
      if (
        d.filename !== 'invoice-' + d.number + '.pdf' ||
        d.url !==
          (cancelled
            ? ''
            : '/api/v3/sessions/' +
              s.sessionId +
              '/invoices/' +
              d.documentId) ||
        d.revision > s.revision
      )
        fail();
      let total = 0;
      for (const l of d.lines) {
        const p = products.get(l.id),
          part = parts.find((p) => p.warehouseId === l.warehouseId);
        if (
          !p ||
          !part ||
          !stores.has(l.warehouseId) ||
          (isCurrent && assignedWarehouse(l.id) !== l.warehouseId) ||
          l.clientName !== p.clientName ||
          l.supplierName !== p.supplierName ||
          l.supplierSku !== p.supplierSku ||
          l.unit !== p.unit ||
          l.unitPriceKopecks !== p.unitPriceKopecks ||
          l.lineTotalKopecks !== l.quantity * l.unitPriceKopecks ||
          !Number.isSafeInteger(l.lineTotalKopecks)
        )
          fail();
        total += l.lineTotalKopecks;
        if (part && part.stage !== 'cancelled') {
          const t = totals(l.id, l.warehouseId);
          t.invoiced += l.quantity;
          if (part.paidAt) t.paid += l.quantity;
          if (part.stage === 'shipped') t.shipped += l.quantity;
          else if (!ended) t.committed += l.quantity;
        }
      }
      if (!Number.isSafeInteger(total) || total !== d.totalKopecks) fail();
      for (const p of parts) {
        const paid = ['paid', 'preparing', 'shipped'].includes(p.stage),
          prep = ['preparing', 'shipped'].includes(p.stage),
          shipped = p.stage === 'shipped';
        const lines = d.lines.filter((l) => l.warehouseId === p.warehouseId),
          lead = Math.max(0, ...lines.map((l) => l.leadBusinessDays));
        if (
          !lines.length ||
          p.totalKopecks !==
            lines.reduce((n, l) => n + l.lineTotalKopecks, 0) ||
          Boolean(p.paidAt) !== paid ||
          Boolean(p.preparingAt) !== prep ||
          Boolean(p.shippedAt) !== shipped ||
          Boolean(p.cancelledAt) !== (p.stage === 'cancelled') ||
          Boolean(p.plannedDate) !== paid ||
          (p.paidAt &&
            ((!legacy && !current) ||
              p.plannedDate !== plannedDate(p.paidAt, lead))) ||
          p.paidAt !== d.paidAt ||
          p.cancelledAt !== d.cancelledAt
        )
          fail();
      }
      const allShipped = parts.every((p) => p.stage === 'shipped'),
        someShipped = parts.some((p) => p.stage === 'shipped');
      const derived = cancelled
        ? 'cancelled'
        : !d.paidAt
          ? 'invoiced'
          : allShipped
            ? 'shipped'
            : someShipped
              ? 'partially_shipped'
              : parts.some((p) => p.stage === 'preparing')
                ? 'preparing'
                : 'paid';
      const dates = (field: 'preparingAt' | 'shippedAt' | 'plannedDate') =>
        parts
          .flatMap((p) => (p[field] ? [p[field]!] : []))
          .sort((a, b) =>
            field === 'plannedDate'
              ? a.localeCompare(b)
              : Date.parse(a) - Date.parse(b),
          );
      if (
        d.stage !== derived ||
        (cancelled && parts.some((p) => p.stage !== 'cancelled')) ||
        (!cancelled && parts.some((p) => p.stage === 'cancelled')) ||
        d.preparingAt !== (dates('preparingAt')[0] ?? null) ||
        d.shippedAt !==
          (allShipped ? (dates('shippedAt').at(-1) ?? null) : null) ||
        d.plannedDate !== (dates('plannedDate').at(-1) ?? null)
      )
        fail();
    }
    for (const w of s.warehouses)
      if (
        s.documents
          .flatMap(documentParts)
          .filter(
            (p) => p.warehouseId === w.id && activeStages.includes(p.stage),
          ).length > 1
      )
        fail();
    const amounts = Object.fromEntries(kinds.map((k) => [k, 0])) as Record<
        (typeof kinds)[number],
        number
      >,
      quantities = { ...amounts };
    let fulfilled = 0,
      complete = true,
      matched = 0,
      pending = 0,
      excluded = 0;
    for (const [idx, i] of v.items.entries()) {
      const p = products.get(i.id);
      if (!p) {
        fail();
        continue;
      }
      if (
        i.id !== idx + 1 ||
        i.sourceId !== i.id ||
        i.clientName !== p.clientName ||
        i.requestedQuantity !== p.requestedQuantity ||
        i.unit !== p.unit ||
        !exactIds(
          i.allocations.map((a) => a.warehouseId),
          profile,
        )
      )
        fail();
      const q = { ...amounts };
      for (const k of kinds) q[k] = 0;
      for (const a of i.allocations) {
        const t = totals(i.id, a.warehouseId),
          seed = seedFor(i.id, a.warehouseId);
        if (
          a.onHand !== seed - t.shipped ||
          a.shipped !== t.shipped ||
          a.committed !== t.committed ||
          a.reserved !== a.draft + a.committed ||
          a.available !== a.onHand - a.reserved ||
          a.reserved > a.onHand ||
          (ended && a.reserved !== 0) ||
          (i.excluded && a.draft !== 0)
        )
          fail();
        q.selected += a.draft + t.invoiced;
        q.reserved += a.reserved;
        q.invoiced += t.invoiced;
        q.paid += t.paid;
        q.shipped += t.shipped;
      }
      for (const k of kinds) {
        if (i[`${k}Quantity`] !== q[k]) fail();
        quantities[k] += q[k];
        amounts[k] += q[k] * p.unitPriceKopecks;
      }
      const currentEta =
        s.warehouses
          .flatMap((w) => {
            const terms = allocationTerms(i, w.id, s.documents);
            return terms.length ? [w.name + ': ' + terms.join(', ')] : [];
          })
          .join('; ') || null;
      const legacyEta =
        s.warehouses
          .flatMap((w) => {
            const allocation = i.allocations.find(
              (a) => a.warehouseId === w.id,
            );
            return allocation &&
              allocation.draft + totals(i.id, w.id).invoiced > 0
              ? [w.name + ': ' + w.leadBusinessDays + ' раб. дн. после оплаты']
              : [];
          })
          .join('; ') || null;
      if (
        i.shippingEta !== currentEta &&
        (!isLegacy || hasCurrentDocuments || i.shippingEta !== legacyEta)
      )
        fail();
      const has = q.selected > 0;
      if (
        q.selected > i.targetQuantity ||
        i.remainingQuantity !== i.targetQuantity - q.shipped ||
        i.unselectedQuantity !== i.targetQuantity - q.selected ||
        i.quantity !== (has ? q.selected : i.targetQuantity) ||
        i.status !== (has ? 'matched' : i.excluded ? 'excluded' : 'pending') ||
        i.supplierName !== (has ? p.supplierName : null) ||
        i.supplierSku !== (has ? p.supplierSku : null) ||
        i.unitPriceKopecks !== (has ? p.unitPriceKopecks : null) ||
        i.lineTotalKopecks !== (has ? q.selected * p.unitPriceKopecks : null) ||
        Boolean(i.shippingEta) !== has
      )
        fail();
      if (has) matched++;
      else if (i.excluded) excluded++;
      else pending++;
      if (i.remainingQuantity === 0) fulfilled++;
      else if (!i.excluded) complete = false;
    }
    for (const k of kinds)
      if (
        !Number.isSafeInteger(amounts[k]) ||
        v[`${k}Kopecks`] !== amounts[k] ||
        v[`${k}Quantity`] !== quantities[k]
      )
        fail();
    complete = complete && quantities.selected === quantities.shipped;
    const partial = quantities.shipped > 0 && !complete;
    let stage: Stage = s.stage,
      label: string;
    if (ended) label = 'Обработка завершена при открытии новой заявки';
    else if (s.stage === 'received') {
      label = 'Заявка получена';
      complete = false;
      if (quantities.selected !== 0) fail();
    } else if (complete) {
      stage = 'shipped';
      label = quantities.shipped
        ? 'Товары отгружены'
        : 'Обработка завершена: позиции исключены';
      if (fulfilled < 10 && quantities.shipped)
        label = `Обработка завершена: отгружено ${fulfilled} из 10, остаток исключён`;
    } else if (partial) {
      stage = 'preparing';
      label = `Частично отгружено: ${fulfilled} из 10`;
    } else {
      const d = activeStages.find((st) =>
        s.documents.some((x) => documentParts(x).some((p) => p.stage === st)),
      );
      stage = (d ?? 'matching') as Stage;
      label = stageLabels[stage];
    }
    if (
      v.count !== 10 ||
      v.matched !== matched ||
      v.pending !== pending ||
      v.excluded !== excluded ||
      v.totalKopecks !== (matched ? amounts.selected : null) ||
      v.fulfilledPositions !== fulfilled ||
      v.complete !== complete ||
      v.partial !== partial ||
      v.invoiceAvailable !== s.documents.some((d) => d.stage !== 'cancelled') ||
      s.stage !== stage ||
      v.statusLabel !== label
    )
      fail();
    if (
      s.history.length !== s.revision + 1 ||
      s.history[0]?.type !== 'created' ||
      s.history.at(-1)?.stage !== s.stage ||
      s.history.some(
        (e, i) => e.revision !== i || (i > 0 && e.type === 'created'),
      )
    )
      fail();
    for (const e of s.history) {
      if (e.type === 'selection_started') {
        if (
          new Set(e.details.productIds).size !== e.details.productIds.length ||
          e.details.productIds.some((id) => !products.has(id) || id === 10)
        )
          fail();
      }
      if (e.type === 'selection_changed') {
        const id = e.details.productId;
        if (!products.has(id)) fail();
        for (const state of [e.details.before, e.details.after]) {
          if (
            !exactIds(
              state.allocations.map((a) => a.warehouseId),
              profile,
            ) ||
            state.allocations.some(
              (a) => a.quantity > seedFor(id, a.warehouseId),
            ) ||
            state.allocations.reduce((n, a) => n + a.quantity, 0) >
              state.targetQuantity ||
            (state.excluded && state.allocations.some((a) => a.quantity !== 0))
          )
            fail();
        }
      }
    }
    const issued = new Map<
      string,
      Map<WarehouseId, FulfillmentPart['stage']>
    >();
    for (const e of s.history) {
      if (e.type === 'created' && e.stage !== e.details.initialStage) fail();
      if (!('documentId' in e.details)) continue;
      const d = docs.get(e.details.documentId);
      if (!d) {
        fail();
        continue;
      }
      const parts = documentParts(d),
        ids = parts.map((p) => p.warehouseId),
        selected = d.warehouseId === null,
        states = issued.get(d.documentId);
      if (e.type === 'invoice_issued' || e.type === 'selected_invoice_issued') {
        if (
          states ||
          selected !== (e.type === 'selected_invoice_issued') ||
          d.revision !== e.revision ||
          d.issuedAt !== e.at ||
          d.number !== e.details.number ||
          d.totalKopecks !== e.details.totalKopecks ||
          JSON.stringify(d.lines) !== JSON.stringify(e.details.lines) ||
          !(e.type === 'selected_invoice_issued'
            ? exactIds(e.details.warehouseIds, ids)
            : e.details.warehouseId === d.warehouseId)
        )
          fail();
        // Verify occupation at historical issue, not only final state.
        if (
          [...issued.values()].some((map) =>
            ids.some((id) => activeStages.includes(map.get(id) ?? '')),
          )
        )
          fail();
        issued.set(d.documentId, new Map(ids.map((id) => [id, 'invoiced'])));
      } else if (
        e.type === 'selected_payment_recorded' ||
        e.type === 'selected_invoice_cancelled'
      ) {
        const pay = e.type === 'selected_payment_recorded',
          to = pay ? 'paid' : 'cancelled';
        if (
          !selected ||
          !states ||
          !exactIds(e.details.warehouseIds, ids) ||
          e.details.totalKopecks !== d.totalKopecks ||
          (pay ? d.paidAt : d.cancelledAt) !== e.at ||
          ids.some((id) => states.get(id) !== 'invoiced')
        )
          fail();
        for (const id of ids) states?.set(id, to);
      } else if ('warehouseId' in e.details) {
        const transitions = {
          payment_recorded: ['invoiced', 'paid'],
          preparation_started: ['paid', 'preparing'],
          shipment_recorded: ['preparing', 'shipped'],
          invoice_cancelled: ['invoiced', 'cancelled'],
          selected_preparation_started: ['paid', 'preparing'],
          selected_shipment_recorded: ['preparing', 'shipped'],
        } as const;
        const details = e.details;
        const transition = transitions[e.type as keyof typeof transitions],
          part = parts.find((p) => p.warehouseId === details.warehouseId);
        if (
          !transition ||
          !part ||
          !states ||
          selected !== e.type.startsWith('selected_')
        ) {
          fail();
          continue;
        }
        const [from, to] = transition;
        if (
          states.get(part.warehouseId) !== from ||
          e.details.from !== from ||
          e.details.to !== to ||
          e.details.totalKopecks !== part.totalKopecks ||
          (to === 'paid'
            ? part.paidAt
            : to === 'preparing'
              ? part.preparingAt
              : to === 'shipped'
                ? part.shippedAt
                : part.cancelledAt) !== e.at
        )
          fail();
        states.set(part.warehouseId, to);
      } else fail();
    }
    if (
      s.documents.some((d) =>
        documentParts(d).some(
          (p) => issued.get(d.documentId)?.get(p.warehouseId) !== p.stage,
        ),
      )
    )
      fail();
    const ledger = new Map<string, z.infer<typeof balances>>();
    const moveIds = new Set<string>();
    for (const m of s.movements) {
      const key = m.productId + ':' + m.warehouseId,
        seed = seedFor(m.productId, m.warehouseId);
      const prev = ledger.get(key) ?? {
        onHand: seed,
        reserved: 0,
        draft: 0,
        available: seed,
      };
      if (
        moveIds.has(m.id) ||
        m.revision > s.revision ||
        !products.has(m.productId) ||
        !stores.has(m.warehouseId) ||
        (isCurrent && assignedWarehouse(m.productId) !== m.warehouseId) ||
        JSON.stringify(prev) !== JSON.stringify(m.before) ||
        m.after.available !== m.after.onHand - m.after.reserved ||
        m.after.draft > m.after.reserved ||
        m.after.reserved > m.after.onHand
      )
        fail();
      moveIds.add(m.id);
      const delta = [
          m.after.onHand - m.before.onHand,
          m.after.reserved - m.before.reserved,
          m.after.draft - m.before.draft,
        ],
        q = m.quantity;
      const expected =
        m.type === 'reserve'
          ? [0, q, q]
          : m.type === 'commit'
            ? [0, 0, -q]
            : m.type === 'ship'
              ? [-q, -q, 0]
              : m.type === 'reset_release'
                ? [0, -q, -m.before.draft]
                : [0, -q, m.documentId ? 0 : -q];
      if (
        delta.some((x, i) => x !== expected[i]) ||
        (m.documentId !== null &&
          !docs
            .get(m.documentId)
            ?.lines.some(
              (l) =>
                l.id === m.productId &&
                l.warehouseId === m.warehouseId &&
                l.quantity === m.quantity,
            )) ||
        ((m.type === 'commit' || m.type === 'ship') && m.documentId === null) ||
        ((m.type === 'reserve' || m.type === 'reset_release') &&
          m.documentId !== null)
      )
        fail();
      ledger.set(key, m.after);
    }
    const byRevision = new Map<number, typeof s.movements>();
    for (const m of s.movements) {
      const group = byRevision.get(m.revision) ?? [];
      group.push(m);
      byRevision.set(m.revision, group);
      const e = s.history[m.revision];
      if (!e || e.at !== m.at) fail();
      if (
        m.type === 'commit' &&
        ((e?.type !== 'invoice_issued' &&
          e?.type !== 'selected_invoice_issued') ||
          e.details.documentId !== m.documentId)
      )
        fail();
      if (
        m.type === 'ship' &&
        ((e?.type !== 'shipment_recorded' &&
          e?.type !== 'selected_shipment_recorded') ||
          e.details.documentId !== m.documentId ||
          e.details.warehouseId !== m.warehouseId)
      )
        fail();
      if (
        m.type === 'release' &&
        m.documentId !== null &&
        ((e?.type !== 'invoice_cancelled' &&
          e?.type !== 'selected_invoice_cancelled') ||
          e.details.documentId !== m.documentId)
      )
        fail();
      if (m.type === 'reset_release' && e?.type !== 'workspace_reset') fail();
      if (
        (m.type === 'reserve' ||
          (m.type === 'release' && m.documentId === null)) &&
        e?.type !== 'created' &&
        e?.type !== 'selection_started' &&
        e?.type !== 'selection_changed'
      )
        fail();
    }
    for (const e of s.history) {
      if (!('documentId' in e.details)) continue;
      const d = docs.get(e.details.documentId);
      if (!d) continue;
      const kind =
        e.type === 'invoice_issued' || e.type === 'selected_invoice_issued'
          ? 'commit'
          : e.type === 'shipment_recorded' ||
              e.type === 'selected_shipment_recorded'
            ? 'ship'
            : e.type === 'invoice_cancelled' ||
                e.type === 'selected_invoice_cancelled'
              ? 'release'
              : null;
      const detail = e.details;
      const lines = kind
        ? kind === 'ship' && 'warehouseId' in detail
          ? d.lines.filter((l) => l.warehouseId === detail.warehouseId)
          : d.lines
        : [];
      const moves = byRevision.get(e.revision) ?? [];
      if (
        moves.length !== lines.length ||
        lines.some(
          (l) =>
            moves.filter(
              (m) =>
                m.type === kind &&
                m.documentId === d.documentId &&
                m.productId === l.id &&
                m.warehouseId === l.warehouseId &&
                m.quantity === l.quantity,
            ).length !== 1,
        )
      )
        fail();
    }
    const draftByKey = new Map<string, number>();
    const targets = new Map(
      s.catalogue.map((p) => [
        p.id,
        { targetQuantity: p.requestedQuantity, excluded: false },
      ]),
    );
    for (const e of s.history) {
      const moves = byRevision.get(e.revision) ?? [];
      const selection = e.type === 'selection_changed' ? e.details : null;
      const draft = (id: number, w: WarehouseId) =>
        draftByKey.get(id + ':' + w) ?? 0;
      if (selection) {
        const old = targets.get(selection.productId);
        if (
          !old ||
          old.targetQuantity !== selection.before.targetQuantity ||
          old.excluded !== selection.before.excluded ||
          selection.before.allocations.some(
            (a) => a.quantity !== draft(selection.productId, a.warehouseId),
          ) ||
          moves.some((m) => m.productId !== selection.productId)
        )
          fail();
      }
      for (const m of moves)
        draftByKey.set(m.productId + ':' + m.warehouseId, m.after.draft);
      if (selection) {
        if (
          selection.after.allocations.some(
            (a) => a.quantity !== draft(selection.productId, a.warehouseId),
          )
        )
          fail();
        targets.set(selection.productId, {
          targetQuantity: selection.after.targetQuantity,
          excluded: selection.after.excluded,
        });
      }
    }
    for (const i of v.items) {
      const t = targets.get(i.id);
      if (
        !t ||
        i.targetQuantity !== t.targetQuantity ||
        i.excluded !== t.excluded
      )
        fail();
    }
    for (const i of v.items)
      for (const a of i.allocations) {
        const last = ledger.get(i.id + ':' + a.warehouseId);
        if (
          last
            ? last.onHand !== a.onHand ||
              last.reserved !== a.reserved ||
              last.draft !== a.draft ||
              last.available !== a.available
            : a.reserved !== 0 || a.shipped !== 0
        )
          fail();
      }
  });
export type Snapshot = z.infer<typeof snapshotSchema>;
export const sessionCredentialsSchema = z
  .strictObject({
    sessionId: z.uuid(),
    readerToken: text,
    employeeToken: text,
    expiresAt: at,
  })
  .refine((x) => x.readerToken !== x.employeeToken);
export type SessionCredentials = z.infer<typeof sessionCredentialsSchema>;
export const demoSessionSchema = z
  .strictObject({
    sessionId: z.uuid(),
    readerToken: text,
    employeeToken: text,
    expiresAt: at,
    snapshot: snapshotSchema,
  })
  .refine(
    (x) =>
      x.readerToken !== x.employeeToken &&
      x.snapshot.sessionId === x.sessionId &&
      x.snapshot.expiresAt === x.expiresAt &&
      x.snapshot.revision === 0 &&
      x.snapshot.endedAt === null,
  );
export type DemoSession = z.infer<typeof demoSessionSchema>;
