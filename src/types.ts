import { z } from 'zod';
export const stageIds = [
  'received',
  'matching',
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
export const stageSchema = z.enum(stageIds);
export type Stage = z.infer<typeof stageSchema>;
export const stageLabels: Record<Stage, string> = {
  received: 'Заявка получена',
  matching: 'Подбираем товары',
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
};
const text = z.string().refine((s) => s.trim().length > 0);
const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const originalPdfSha =
  '2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd';
export const itemSchema = z
  .strictObject({
    id: positive,
    sourceId: positive.nullable(),
    clientName: text,
    supplierName: text.nullable(),
    supplierSku: text.nullable(),
    quantity: positive.max(1000000),
    unit: text,
    unitPriceKopecks: count.max(100000000000).nullable(),
    lineTotalKopecks: count.nullable(),
    shippingEta: text.nullable(),
    status: z.enum(['matched', 'pending']),
  })
  .readonly();
export type Item = z.infer<typeof itemSchema>;
export type AddItemInput = {
  clientName: string;
  quantity: number;
  unit: string;
};
export type OfferInput = {
  supplierName: string;
  supplierSku: string;
  unitPriceKopecks: number;
  shippingEta?: string | null;
};
export type PatchItemInput = Partial<AddItemInput> & {
  offer?: OfferInput | null;
};
const stageDetailsSchema = z.strictObject({
  id: stageSchema,
  label: text,
  description: text,
  next: text,
  action: text,
});
export type StageDetails = z.infer<typeof stageDetailsSchema>;
const baseEvent = { revision: count, stage: stageSchema, at: timestamp };
const eventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ...baseEvent,
    type: z.literal('created'),
    details: z.strictObject({ initialStage: stageSchema, count: count }),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('item_added'),
    details: z.strictObject({ itemId: positive, after: itemSchema }),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('item_updated'),
    details: z.strictObject({
      itemId: positive,
      before: itemSchema,
      after: itemSchema,
    }),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('item_removed'),
    details: z.strictObject({ itemId: positive, before: itemSchema }),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('stage_changed'),
    details: z.union([
      z.strictObject({
        from: z.literal('received'),
        to: z.literal('matching'),
        importedOfferItemIds: z.array(positive),
      }),
      z.strictObject({
        from: stageSchema,
        to: stageSchema,
        documentId: z.uuid(),
        totalKopecks: count,
        matched: positive,
      }),
    ]),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('invoice_issued'),
    details: z.strictObject({
      from: z.literal('matching'),
      to: z.literal('invoiced'),
      documentId: z.uuid(),
      number: text,
      totalKopecks: count,
      matched: positive,
    }),
  }),
  z.strictObject({
    ...baseEvent,
    type: z.literal('invoice_cancelled'),
    details: z.strictObject({
      from: z.literal('invoiced'),
      to: z.literal('matching'),
      documentId: z.uuid(),
      number: text,
    }),
  }),
]);
export type HistoryEntry = z.infer<typeof eventSchema>;
const payerSchema = z.strictObject({
  name: text,
  inn: z.string().regex(/^\d{10}$/),
  kpp: z.string().regex(/^\d{9}$/),
  address: text,
  email: z.email(),
  isFictional: z.literal(true),
  note: text,
});
const filename = z.string().regex(/^invoice-[A-Za-z0-9-]+\.pdf$/);
const documentSchema = z.strictObject({
  documentId: z.uuid(),
  number: text,
  filename,
  issuedAt: timestamp,
  revision: positive,
  totalKopecks: count,
  matched: positive,
  sha256: sha,
  cancelledAt: timestamp.nullable(),
});
export type InvoiceDocument = z.infer<typeof documentSchema>;
const invoiceSchema = z.strictObject({
  number: z.string(),
  filename: z.string(),
  url: z.string(),
  isTraining: z.literal(true),
  note: text,
  status: z.enum(['unavailable', 'preliminary', 'issued']),
  documentId: z.uuid().nullable(),
  issuedAt: timestamp.nullable(),
  totalKopecks: count.nullable(),
  matched: positive.nullable(),
  sha256: sha.nullable(),
});
const viewSchema = z.strictObject({
  items: z.array(itemSchema).max(100),
  matched: count,
  pending: count,
  count: count,
  totalKopecks: count.nullable(),
  invoiceAvailable: z.boolean(),
  paymentLabel: text,
  paymentStatus: z.enum(['not_invoiced', 'unpaid', 'paid']),
  paidKopecks: count.nullable(),
  fulfillmentStatus: z.enum(['not_started', 'preparing', 'shipped']),
});
function validItem(i: Item) {
  if (i.sourceId !== null && i.sourceId !== i.id) return false;
  if (i.status === 'pending')
    return [
      i.supplierName,
      i.supplierSku,
      i.unitPriceKopecks,
      i.lineTotalKopecks,
      i.shippingEta,
    ].every((x) => x === null);
  return (
    i.supplierName !== null &&
    i.supplierSku !== null &&
    i.unitPriceKopecks !== null &&
    i.lineTotalKopecks !== null &&
    Number.isSafeInteger(i.quantity * i.unitPriceKopecks) &&
    i.lineTotalKopecks === i.quantity * i.unitPriceKopecks
  );
}
export const snapshotSchema = z
  .strictObject({
    sessionId: z.uuid(),
    orderNumber: text,
    payer: payerSchema,
    invoice: invoiceSchema,
    stage: stageSchema,
    revision: count,
    stages: z.array(stageDetailsSchema),
    view: viewSchema,
    history: z.array(eventSchema).min(1),
    expiresAt: timestamp,
    documents: z.array(documentSchema),
  })
  .superRefine((s, ctx) => {
    const fail = () =>
      ctx.addIssue({ code: 'custom', message: 'Inconsistent snapshot' });
    const v = s.view,
      index = stageIds.indexOf(s.stage),
      paid = index >= 3,
      editable = index < 2,
      inv = s.invoice;
    if (
      s.stages.length !== stageIds.length ||
      s.stages.some(
        (d, i) => d.id !== stageIds[i] || d.label !== stageLabels[d.id],
      )
    )
      fail();
    let matched = 0,
      total = 0;
    const ids = new Set<number>(),
      sources = new Set<number>();
    for (const i of v.items) {
      if (
        !validItem(i) ||
        ids.has(i.id) ||
        (i.sourceId !== null && sources.has(i.sourceId))
      )
        fail();
      ids.add(i.id);
      if (i.sourceId !== null) sources.add(i.sourceId);
      if (i.status === 'matched') {
        matched++;
        total += i.lineTotalKopecks ?? 0;
      }
    }
    if (
      !Number.isSafeInteger(total) ||
      v.count !== v.items.length ||
      v.matched !== matched ||
      v.pending !== v.count - matched ||
      v.totalKopecks !== (matched ? total : null) ||
      (index === 0 && matched !== 0)
    )
      fail();
    const payment = index === 0 ? 'not_invoiced' : paid ? 'paid' : 'unpaid';
    if (
      v.paymentStatus !== payment ||
      v.paymentLabel !==
        {
          not_invoiced: 'Счёта ещё нет',
          paid: 'Оплачено',
          unpaid: 'Не оплачено',
        }[payment] ||
      v.paidKopecks !== (paid ? v.totalKopecks : null) ||
      v.fulfillmentStatus !==
        (index === 5 ? 'shipped' : index === 4 ? 'preparing' : 'not_started') ||
      v.invoiceAvailable !== (inv.status !== 'unavailable')
    )
      fail();
    const docs = new Map(s.documents.map((d) => [d.documentId, d]));
    if (
      docs.size !== s.documents.length ||
      new Set(s.documents.map((d) => d.number)).size !== s.documents.length
    )
      fail();
    const active = s.documents.filter((d) => d.cancelledAt === null);
    if (active.length !== (editable ? 0 : 1)) fail();
    if (inv.status === 'unavailable') {
      if (
        !editable ||
        [inv.number, inv.filename, inv.url].some((x) => x !== '') ||
        [
          inv.documentId,
          inv.issuedAt,
          inv.totalKopecks,
          inv.matched,
          inv.sha256,
        ].some((x) => x !== null)
      )
        fail();
    } else if (inv.status === 'preliminary') {
      if (
        s.stage !== 'matching' ||
        s.documents.length ||
        inv.documentId !== null ||
        inv.issuedAt !== null ||
        inv.number !== 'DEMO-853933' ||
        inv.filename !== 'invoice-demo.pdf' ||
        inv.url !== '/materials/invoice-demo.pdf' ||
        inv.sha256 !== originalPdfSha ||
        v.count !== 10 ||
        matched !== 9 ||
        v.totalKopecks !== 13178600 ||
        inv.totalKopecks !== v.totalKopecks ||
        inv.matched !== matched ||
        s.history.some((e) => e.type.startsWith('item_'))
      )
        fail();
    } else {
      const d = active[0];
      if (
        editable ||
        !d ||
        inv.documentId !== d.documentId ||
        inv.number !== d.number ||
        inv.filename !== d.filename ||
        inv.issuedAt !== d.issuedAt ||
        inv.sha256 !== d.sha256 ||
        inv.totalKopecks !== d.totalKopecks ||
        inv.matched !== d.matched ||
        d.totalKopecks !== v.totalKopecks ||
        d.matched !== matched ||
        inv.url !== '/api/v2/sessions/' + s.sessionId + '/invoice'
      )
        fail();
    }
    if (
      s.history.length !== s.revision + 1 ||
      s.history.at(-1)?.stage !== s.stage
    )
      fail();
    let prior: Stage | undefined;
    const issued = new Set<string>(),
      cancelled = new Set<string>();
    let activeId: string | null = null;
    for (const [n, e] of s.history.entries()) {
      if (e.revision !== n) fail();
      if (e.type === 'created') {
        if (
          n !== 0 ||
          !['received', 'matching'].includes(e.stage) ||
          e.details.initialStage !== e.stage
        )
          fail();
      } else if (
        e.type === 'item_added' ||
        e.type === 'item_updated' ||
        e.type === 'item_removed'
      ) {
        if (e.stage !== prior || !['received', 'matching'].includes(e.stage))
          fail();
        const items = [
          ...('before' in e.details ? [e.details.before] : []),
          ...('after' in e.details ? [e.details.after] : []),
        ];
        if (
          items.some((i) => i.id !== e.details.itemId || !validItem(i)) ||
          (e.type === 'item_added' && e.details.after.sourceId !== null) ||
          (e.type === 'item_updated' &&
            e.details.before.sourceId !== e.details.after.sourceId)
        )
          fail();
      } else if (e.type === 'invoice_issued') {
        const d = docs.get(e.details.documentId);
        if (
          prior !== 'matching' ||
          e.stage !== 'invoiced' ||
          activeId !== null ||
          issued.has(e.details.documentId) ||
          !d ||
          d.revision !== n ||
          d.number !== e.details.number ||
          d.matched !== e.details.matched ||
          d.totalKopecks !== e.details.totalKopecks ||
          d.issuedAt !== e.at
        )
          fail();
        issued.add(e.details.documentId);
        activeId = e.details.documentId;
      } else if (e.type === 'invoice_cancelled') {
        const d = docs.get(e.details.documentId);
        if (
          prior !== 'invoiced' ||
          e.stage !== 'matching' ||
          activeId !== e.details.documentId ||
          !d ||
          d.cancelledAt !== e.at ||
          d.number !== e.details.number ||
          cancelled.has(e.details.documentId)
        )
          fail();
        cancelled.add(e.details.documentId);
        activeId = null;
      } else {
        if (
          !prior ||
          e.stage === 'invoiced' ||
          stageIds.indexOf(e.stage) !== stageIds.indexOf(prior) + 1 ||
          e.details.from !== prior ||
          e.details.to !== e.stage
        )
          fail();
        if ('documentId' in e.details) {
          const d = docs.get(e.details.documentId);
          if (
            activeId !== e.details.documentId ||
            !d ||
            d.totalKopecks !== e.details.totalKopecks ||
            d.matched !== e.details.matched ||
            e.stage === 'matching'
          )
            fail();
        } else if (
          e.stage !== 'matching' ||
          new Set(e.details.importedOfferItemIds).size !==
            e.details.importedOfferItemIds.length
        )
          fail();
      }
      if (n === 0 && e.type !== 'created') fail();
      prior = e.stage;
    }
    if (
      issued.size !== docs.size ||
      s.documents.some(
        (d) =>
          !issued.has(d.documentId) ||
          (d.cancelledAt !== null) !== cancelled.has(d.documentId),
      ) ||
      activeId !== (active[0]?.documentId ?? null)
    )
      fail();
  });
export type Snapshot = z.infer<typeof snapshotSchema>;
export const sessionCredentialsSchema = z
  .strictObject({
    sessionId: z.uuid(),
    readerToken: text,
    employeeToken: text,
    expiresAt: timestamp,
  })
  .refine((x) => x.readerToken !== x.employeeToken);
export type SessionCredentials = z.infer<typeof sessionCredentialsSchema>;
export const demoSessionSchema = z
  .strictObject({
    sessionId: z.uuid(),
    readerToken: text,
    employeeToken: text,
    expiresAt: timestamp,
    snapshot: snapshotSchema,
  })
  .refine(
    (x) =>
      x.readerToken !== x.employeeToken &&
      x.snapshot.sessionId === x.sessionId &&
      x.snapshot.expiresAt === x.expiresAt &&
      x.snapshot.revision === 0,
  );
export type DemoSession = z.infer<typeof demoSessionSchema>;
