/// <reference types="vite/client" />
import { z } from 'zod';
import source from './data/order.json';

const text = z
  .string()
  .refine((value) => value.trim().length > 0, 'Empty text');
const positiveInt = z.number().int().positive();
const kopecks = z.number().int().nonnegative();
const itemSchema = z
  .strictObject({
    id: positiveInt,
    clientName: text,
    supplierName: text.nullable(),
    supplierSku: text.nullable(),
    quantity: positiveInt,
    unit: text,
    unitPriceKopecks: kopecks.nullable(),
    lineTotalKopecks: kopecks.nullable(),
    shippingEta: text.nullable(),
    status: z.enum(['matched', 'pending']),
  })
  .readonly();

export type Item = z.infer<typeof itemSchema>;

const orderSchema = z
  .strictObject({
    number: text,
    paymentStatus: z.literal('unpaid'),
    processedCount: kopecks,
    totalCount: positiveInt,
    currency: z.literal('RUB'),
    totalKopecks: kopecks,
    payer: z
      .strictObject({
        name: text,
        inn: z.string().regex(/^\d{10}$/),
        kpp: z.string().regex(/^\d{9}$/),
        address: text,
        email: z.email(),
        isFictional: z.literal(true),
        note: text,
      })
      .readonly(),
    invoice: z
      .strictObject({
        number: text,
        filename: z.literal('invoice-demo.pdf'),
        url: z.literal('/materials/invoice-demo.pdf'),
        isTraining: z.literal(true),
        note: text,
      })
      .readonly(),
    items: z.array(itemSchema).min(1).readonly(),
    processingNote: text,
  })
  .readonly();

/** Fail closed on malformed data or a discrepancy between totals and line items. */
export function validateOrder(input: unknown) {
  const data = orderSchema.parse(input);
  const ids = new Set<number>();
  let matched = 0;
  let total = 0;
  for (const item of data.items) {
    if (ids.has(item.id)) throw new Error(`Duplicate item id: ${item.id}`);
    ids.add(item.id);
    if (item.status === 'pending') {
      if (
        [
          item.supplierName,
          item.supplierSku,
          item.unitPriceKopecks,
          item.lineTotalKopecks,
          item.shippingEta,
        ].some((value) => value !== null)
      ) {
        throw new Error(`Pending item contains supplier data: ${item.id}`);
      }
      continue;
    }
    if (
      item.supplierName === null ||
      item.supplierSku === null ||
      item.unitPriceKopecks === null ||
      item.lineTotalKopecks === null
    ) {
      throw new Error(`Incomplete matched item: ${item.id}`);
    }
    const amount = item.quantity * item.unitPriceKopecks;
    if (!Number.isSafeInteger(amount) || amount !== item.lineTotalKopecks) {
      throw new Error(`Invalid line total: ${item.id}`);
    }
    total += amount;
    if (!Number.isSafeInteger(total)) throw new Error('Unsafe total');
    matched++;
  }
  if (
    data.totalCount !== data.items.length ||
    data.processedCount !== matched ||
    data.totalKopecks !== total
  ) {
    throw new Error('Order counts or total do not reconcile');
  }
  return data;
}

export const order = validateOrder(source);

export type Stage = 'received' | 'matching' | 'offer' | 'invoiced';
export const initialStage: Stage = 'matching';

type StageDetails = Readonly<{
  id: Stage;
  label: string;
  description: string;
  next: string;
  action: string;
}>;

// The demo's copy is derived from the same validated counts as its item view.
const { processedCount: matched, totalCount } = order;
const pending = totalCount - matched;
const noAction = 'От вас пока ничего не требуется.';
const selectionNext = 'Подберём товары поставщиков и уточним цены и сроки.';
const singular = (count: number) => count % 10 === 1 && count % 100 !== 11;
const positionWord = (count: number) =>
  singular(count)
    ? 'позиция'
    : count % 10 >= 2 &&
        count % 10 <= 4 &&
        (count % 100 < 12 || count % 100 > 14)
      ? 'позиции'
      : 'позиций';
const progressCopy = `Подобрано ${matched} из ${totalCount} ${singular(totalCount) ? 'позиции' : 'позиций'}.`;
const pendingCopy =
  pending === 0
    ? 'Подбор завершён.'
    : `В подборе: ${pending} ${positionWord(pending)}. ${matched === 0 ? 'Цены ещё не уточнены.' : 'Итог может измениться.'}`;
const selectionCopy = `${progressCopy} ${pendingCopy}`;

export const stages: readonly StageDetails[] = Object.freeze([
  Object.freeze({
    id: 'received' as const,
    label: 'Заявка получена',
    description: 'Мы получили вашу заявку. Все позиции ожидают подбора.',
    next: selectionNext,
    action: noAction,
  }),
  Object.freeze({
    id: 'matching' as const,
    label: 'Подбираем товары',
    description: selectionCopy,
    next:
      matched === 0
        ? selectionNext
        : 'Подготовим предложение по подобранным позициям.',
    action:
      matched === 0
        ? noAction
        : `${noAction} Можно скачать предварительный учебный счёт.`,
  }),
  Object.freeze({
    id: 'offer' as const,
    label: 'Предложение готово',
    description:
      matched === 0
        ? `Демонстрационный этап. ${selectionCopy}`
        : `Предложение по подобранным товарам готово. ${selectionCopy}`,
    next:
      matched === 0
        ? selectionNext
        : pending > 0
          ? 'Подготовим учебный счёт по оценённым позициям; подбор продолжается.'
          : 'Следующий этап демонстрации — учебный счёт.',
    action:
      matched === 0
        ? noAction
        : 'Ознакомьтесь с предложением. В прототипе согласование не отправляется.',
  }),
  Object.freeze({
    id: 'invoiced' as const,
    label: 'Счёт выставлен',
    description:
      matched === 0
        ? `Демонстрационный этап. ${selectionCopy}`
        : `Учебный счёт доступен. ${selectionCopy}`,
    next:
      matched === 0
        ? selectionNext
        : pending > 0
          ? 'Продолжим подбор и уточним итоговую сумму.'
          : 'Демонстрация обработки завершена.',
    action:
      matched === 0
        ? noAction
        : 'Скачайте учебный счёт для ознакомления. Он не предназначен для оплаты.',
  }),
]);

const receivedItems: readonly Item[] = Object.freeze(
  order.items.map((item) =>
    Object.freeze({
      ...item,
      supplierName: null,
      supplierSku: null,
      unitPriceKopecks: null,
      lineTotalKopecks: null,
      shippingEta: null,
      status: 'pending' as const,
    }),
  ),
);

export function getView(stage: Stage) {
  if (!stages.some((entry) => entry.id === stage))
    throw new Error('Unknown demo stage');
  const items = stage === 'received' ? receivedItems : order.items;
  const matched = items.filter((item) => item.status === 'matched').length;
  const totalKopecks =
    matched === 0
      ? null
      : items.reduce((total, item) => total + (item.lineTotalKopecks ?? 0), 0);
  return Object.freeze({
    items,
    matched,
    pending: items.length - matched,
    count: items.length,
    totalKopecks,
    invoiceAvailable: stage !== 'received',
    paymentLabel: stage === 'received' ? 'Счёта ещё нет' : 'Не оплачено',
  });
}

const rubleFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const fractionalFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function moneyText(kopecks: number): string {
  if (!Number.isSafeInteger(kopecks) || kopecks < 0)
    throw new RangeError('Invalid kopeck amount');
  // BigInt preserves even the last kopeck near Number.MAX_SAFE_INTEGER.
  const amount = BigInt(kopecks);
  const rubles = amount / 100n;
  const remainder = amount % 100n;
  if (remainder === 0n) return rubleFormatter.format(rubles);
  return fractionalFormatter
    .formatToParts(rubles)
    .map((part) =>
      part.type === 'fraction'
        ? remainder.toString().padStart(2, '0')
        : part.value,
    )
    .join('');
}

export const invoiceHref: string =
  import.meta.env.BASE_URL + order.invoice.url.replace(/^\//, '');
