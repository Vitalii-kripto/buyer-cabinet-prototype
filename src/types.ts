import { z } from 'zod';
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
const warehouseId = z.enum(['main', 'remote']);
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
  allocations: z.array(stock).length(2),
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
export type Document = z.infer<typeof batch>;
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
    .length(2),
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
export const snapshotSchema = z
  .strictObject({
    sessionId: z.uuid(),
    orderNumber: text,
    payer,
    stage: stageSchema,
    revision: count,
    expiresAt: at,
    endedAt: at.nullable(),
    warehouses: z.array(warehouse).length(2),
    catalogue: z.array(product).length(10),
    documents: z.array(batch),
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
    if (
      products.size !== 10 ||
      stores.size !== 2 ||
      stores.get('main')?.leadBusinessDays !== 1 ||
      stores.get('remote')?.leadBusinessDays !== 5 ||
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
    for (const d of s.documents) {
      const cancelled = d.stage === 'cancelled',
        paid = ['paid', 'preparing', 'shipped'].includes(d.stage),
        prep = ['preparing', 'shipped'].includes(d.stage),
        shipped = d.stage === 'shipped';
      if (
        d.filename !== 'invoice-' + d.number + '.pdf' ||
        d.url !==
          (cancelled
            ? ''
            : '/api/v3/sessions/' +
              s.sessionId +
              '/invoices/' +
              d.documentId) ||
        d.revision > s.revision ||
        Boolean(d.paidAt) !== paid ||
        Boolean(d.preparingAt) !== prep ||
        Boolean(d.shippedAt) !== shipped ||
        Boolean(d.cancelledAt) !== cancelled ||
        Boolean(d.plannedDate) !== paid ||
        (d.paidAt &&
          d.plannedDate !==
            plannedDate(
              d.paidAt,
              stores.get(d.warehouseId)?.leadBusinessDays ?? 0,
            ))
      )
        fail();
      if (new Set(d.lines.map((l) => l.id)).size !== d.lines.length) fail();
      let total = 0;
      for (const l of d.lines) {
        const p = products.get(l.id);
        if (
          !p ||
          l.warehouseId !== d.warehouseId ||
          l.leadBusinessDays !== stores.get(l.warehouseId)?.leadBusinessDays ||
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
        if (!cancelled) {
          const t = totals(l.id, l.warehouseId);
          t.invoiced += l.quantity;
          if (paid) t.paid += l.quantity;
          if (shipped) t.shipped += l.quantity;
          else if (!ended) t.committed += l.quantity;
        }
      }
      if (!Number.isSafeInteger(total) || total !== d.totalKopecks) fail();
    }
    for (const w of s.warehouses)
      if (
        s.documents.filter(
          (d) => d.warehouseId === w.id && activeStages.includes(d.stage),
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
        new Set(i.allocations.map((a) => a.warehouseId)).size !== 2
      )
        fail();
      const q = { ...amounts };
      for (const k of kinds) q[k] = 0;
      for (const a of i.allocations) {
        const t = totals(i.id, a.warehouseId),
          seed = seeds[i.id - 1]?.[a.warehouseId === 'main' ? 0 : 1];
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
        s.documents.some((x) => x.stage === st),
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
    const issued = new Map<string, string>();
    for (const e of s.history) {
      if (e.type === 'created' && e.stage !== e.details.initialStage) fail();
      if (e.type === 'invoice_issued') {
        const d = docs.get(e.details.documentId);
        if (
          !d ||
          issued.has(e.details.documentId) ||
          d.revision !== e.revision ||
          d.issuedAt !== e.at ||
          d.warehouseId !== e.details.warehouseId ||
          d.number !== e.details.number ||
          d.totalKopecks !== e.details.totalKopecks ||
          JSON.stringify(d.lines) !== JSON.stringify(e.details.lines)
        )
          fail();
        issued.set(e.details.documentId, 'invoiced');
      } else if ('documentId' in e.details) {
        const d = docs.get(e.details.documentId);
        const transitions = {
          payment_recorded: ['invoiced', 'paid'],
          preparation_started: ['paid', 'preparing'],
          shipment_recorded: ['preparing', 'shipped'],
          invoice_cancelled: ['invoiced', 'cancelled'],
        } as const;
        const transition = transitions[e.type as keyof typeof transitions];
        if (!transition) {
          fail();
          continue;
        }
        const [from, to] = transition;
        if (
          !d ||
          issued.get(e.details.documentId) !== from ||
          e.details.from !== from ||
          e.details.to !== to ||
          (to === 'paid'
            ? d.paidAt
            : to === 'preparing'
              ? d.preparingAt
              : to === 'shipped'
                ? d.shippedAt
                : d.cancelledAt) !== e.at ||
          d.warehouseId !== e.details.warehouseId ||
          d.totalKopecks !== e.details.totalKopecks
        )
          fail();
        issued.set(e.details.documentId, to);
      }
    }
    if (s.documents.some((d) => issued.get(d.documentId) !== d.stage)) fail();
    const ledger = new Map<string, z.infer<typeof balances>>();
    const moveIds = new Set<string>();
    for (const m of s.movements) {
      const key = m.productId + ':' + m.warehouseId,
        seed = seeds[m.productId - 1]?.[m.warehouseId === 'main' ? 0 : 1];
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
        (m.documentId !== null && !docs.has(m.documentId))
      )
        fail();
      ledger.set(key, m.after);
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
