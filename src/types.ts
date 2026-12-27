import { z } from 'zod';

export const stageIds = [
  'received',
  'matching',
  'offer',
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
  offer: 'Предложение готово',
  invoiced: 'Счёт выставлен',
  paid: 'Оплата получена',
  preparing: 'Готовим к отгрузке',
  shipped: 'Товары отгружены',
};
const text = z.string().refine((value) => value.trim().length > 0);
const count = z.number().int().nonnegative();
const positive = z.number().int().positive();
const timestamp = z.iso.datetime({ offset: true });
export const itemSchema = z
  .strictObject({
    id: positive,
    clientName: text,
    supplierName: text.nullable(),
    supplierSku: text.nullable(),
    quantity: positive,
    unit: text,
    unitPriceKopecks: count.nullable(),
    lineTotalKopecks: count.nullable(),
    shippingEta: text.nullable(),
    status: z.enum(['matched', 'pending']),
  })
  .readonly();
export type Item = z.infer<typeof itemSchema>;
const stageDetailsSchema = z.strictObject({
  id: stageSchema,
  label: text,
  description: text,
  next: text,
  action: text,
});
export type StageDetails = z.infer<typeof stageDetailsSchema>;
const historySchema = z.strictObject({
  revision: count,
  stage: stageSchema,
  at: timestamp,
});
export type HistoryEntry = z.infer<typeof historySchema>;
const payerSchema = z.strictObject({
  name: text,
  inn: z.string().regex(/^\d{10}$/),
  kpp: z.string().regex(/^\d{9}$/),
  address: text,
  email: z.email(),
  isFictional: z.literal(true),
  note: text,
});
const invoiceSchema = z.strictObject({
  number: text,
  filename: z.literal('invoice-demo.pdf'),
  url: z.literal('/materials/invoice-demo.pdf'),
  isTraining: z.literal(true),
  note: text,
});
const viewSchema = z.strictObject({
  items: z.array(itemSchema).min(1),
  matched: count,
  pending: count,
  count: positive,
  totalKopecks: count.nullable(),
  invoiceAvailable: z.boolean(),
  paymentLabel: text,
  paymentStatus: z.enum(['not_invoiced', 'unpaid', 'paid']),
  paidKopecks: count.nullable(),
  fulfillmentStatus: z.enum(['not_started', 'preparing', 'shipped']),
});
export const snapshotSchema = z
  .strictObject({
    sessionId: z.uuid().nullable(),
    orderNumber: text,
    payer: payerSchema,
    invoice: invoiceSchema,
    stage: stageSchema,
    revision: count,
    stages: z.array(stageDetailsSchema),
    view: viewSchema,
    history: z.array(historySchema),
    expiresAt: timestamp.nullable(),
  })
  .superRefine((s, ctx) => {
    const fail = () =>
      ctx.addIssue({ code: 'custom', message: 'Inconsistent snapshot' });
    const v = s.view,
      index = stageIds.indexOf(s.stage),
      paid = index >= 4;
    if (
      s.stages.length !== stageIds.length ||
      s.stages.some(
        (d, i) => d.id !== stageIds[i] || d.label !== stageLabels[d.id],
      )
    )
      fail();
    let matched = 0,
      total = 0;
    const ids = new Set<number>();
    for (const item of v.items) {
      if (ids.has(item.id)) fail();
      ids.add(item.id);
      if (item.status === 'pending') {
        if (
          [
            item.supplierName,
            item.supplierSku,
            item.unitPriceKopecks,
            item.lineTotalKopecks,
            item.shippingEta,
          ].some((x) => x !== null)
        )
          fail();
      } else {
        matched++;
        if (
          item.supplierName === null ||
          item.supplierSku === null ||
          item.unitPriceKopecks === null ||
          item.lineTotalKopecks === null
        ) {
          fail();
          continue;
        }
        const sum = item.quantity * item.unitPriceKopecks;
        if (!Number.isSafeInteger(sum) || sum !== item.lineTotalKopecks) fail();
        total += sum;
      }
    }
    if (
      !Number.isSafeInteger(total) ||
      v.count !== v.items.length ||
      v.matched !== matched ||
      v.pending !== v.count - matched ||
      v.totalKopecks !== (matched ? total : null)
    )
      fail();
    const status = index === 0 ? 'not_invoiced' : paid ? 'paid' : 'unpaid';
    if (
      v.paymentStatus !== status ||
      v.paymentLabel !==
        {
          not_invoiced: 'Счёта ещё нет',
          unpaid: 'Не оплачено',
          paid: 'Оплачено (демо)',
        }[status] ||
      v.paidKopecks !== (paid ? v.totalKopecks : null) ||
      v.fulfillmentStatus !==
        (index === 6 ? 'shipped' : index === 5 ? 'preparing' : 'not_started') ||
      v.invoiceAvailable !== index > 0 ||
      (index === 0 && matched !== 0)
    )
      fail();
    if (s.sessionId === null) {
      if (s.revision !== 0 || s.history.length !== 0 || s.expiresAt !== null)
        fail();
    } else {
      if (
        s.expiresAt === null ||
        s.history.length !== s.revision + 1 ||
        s.history.at(-1)?.stage !== s.stage
      )
        fail();
      const start = s.history[0]?.stage;
      if (start !== 'received' && start !== 'matching') fail();
      if (
        s.history.some(
          (h, i) =>
            h.revision !== i ||
            h.stage !== stageIds[stageIds.indexOf(start) + i],
        )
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
