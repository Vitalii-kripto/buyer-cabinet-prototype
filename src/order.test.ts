import { describe, expect, it, vi } from 'vitest';
import {
  getView,
  initialStage,
  invoiceHref,
  moneyText,
  order,
  stages,
  validateOrder,
} from './order';
import type { Stage } from './order';

describe('source order', () => {
  it('preserves the original identity, payer and invoice', () => {
    expect(order.number).toBe('853933');
    expect(order.payer).toMatchObject({
      name: 'ООО Учебный покупатель',
      inn: '0000000000',
      kpp: '000000000',
      address: 'Учебный адрес, дом 0',
      email: 'buyer@example.com',
      isFictional: true,
    });
    expect(order.invoice).toMatchObject({
      number: 'DEMO-853933',
      filename: 'invoice-demo.pdf',
      isTraining: true,
    });
    expect(invoiceHref).toBe(
      import.meta.env.BASE_URL + 'materials/invoice-demo.pdf',
    );
  });

  it('reconciles each quantity, price and amount in integer kopecks', () => {
    expect(
      order.items.map((i) => [
        i.id,
        i.quantity,
        i.unitPriceKopecks,
        i.lineTotalKopecks,
      ]),
    ).toEqual([
      [1, 8, 203800, 1630400],
      [2, 32, 90500, 2896000],
      [3, 12, 41000, 492000],
      [4, 10, 45500, 455000],
      [5, 6, 98000, 588000],
      [6, 14, 26500, 371000],
      [7, 8, 19000, 152000],
      [8, 10, 487000, 4870000],
      [9, 2, 862100, 1724200],
      [10, 4, null, null],
    ]);
    expect(order.totalKopecks).toBe(13178600);
    expect(order.items.map((i) => i.shippingEta)).toEqual([
      ...Array(7).fill('2-3 рабочих дня после оплаты'),
      ...Array(2).fill('5-7 рабочих дней после оплаты'),
      null,
    ]);
  });

  it('keeps client and supplier names linked by source id', () => {
    expect(order.items[0]).toMatchObject({
      id: 1,
      clientName: 'Труба НПВХ для наружной канализации SN4 Ду110, 3 м',
      supplierName: 'Труба ПВХ Sinikon DN110×3,2 SN4, 3000 мм',
      supplierSku: 'DEMO-001',
    });
    expect(order.items[9]).toMatchObject({
      id: 10,
      clientName: 'Тройник DN160/110 45°',
      supplierName: null,
      supplierSku: null,
      unitPriceKopecks: null,
      lineTotalKopecks: null,
      shippingEta: null,
      status: 'pending',
    });
  });
});

describe('demo states', () => {
  it('exposes four ordered stages with next step and action, initially matching', () => {
    expect(initialStage).toBe('matching');
    expect(stages.map((s) => [s.id, s.label])).toEqual([
      ['received', 'Заявка получена'],
      ['matching', 'Подбираем товары'],
      ['offer', 'Предложение готово'],
      ['invoiced', 'Счёт выставлен'],
    ]);
    for (const s of stages)
      for (const field of [s.description, s.next, s.action])
        expect(field.trim()).not.toBe('');
  });

  it('hides all supplier and priced fields when received, keeping original request', () => {
    const view = getView('received');
    expect(view).toMatchObject({
      matched: 0,
      pending: 10,
      count: 10,
      totalKopecks: null,
      invoiceAvailable: false,
      paymentLabel: 'Счёта ещё нет',
    });
    expect(
      view.items.map((i) => [i.id, i.clientName, i.quantity, i.unit]),
    ).toEqual(order.items.map((i) => [i.id, i.clientName, i.quantity, i.unit]));
    for (const item of view.items)
      expect(item).toMatchObject({
        supplierName: null,
        supplierSku: null,
        unitPriceKopecks: null,
        lineTotalKopecks: null,
        shippingEta: null,
        status: 'pending',
      });
  });

  it.each<Stage>(['matching', 'offer', 'invoiced'])(
    'preserves the partial offer in %s',
    (stage) => {
      const view = getView(stage);
      expect(view).toMatchObject({
        matched: 9,
        pending: 1,
        count: 10,
        totalKopecks: 13178600,
        invoiceAvailable: true,
        paymentLabel: 'Не оплачено',
      });
      expect(view.items).toEqual(order.items);
      expect(view.items[9].lineTotalKopecks).toBeNull();
    },
  );

  it('does not mutate data on stage switching or permit mutation of nested records', () => {
    const before = JSON.stringify(order);
    const received = getView('received');
    getView('offer');
    getView('invoiced');
    expect(getView('matching').items).toEqual(order.items);
    expect(JSON.stringify(order)).toBe(before);
    expect(Object.isFrozen(order)).toBe(true);
    expect(Object.isFrozen(order.payer)).toBe(true);
    expect(Object.isFrozen(order.invoice)).toBe(true);
    expect(Object.isFrozen(order.items)).toBe(true);
    expect(Object.isFrozen(order.items[0])).toBe(true);
    expect(Object.isFrozen(received.items)).toBe(true);
    expect(Object.isFrozen(received.items[0])).toBe(true);
    expect(Object.isFrozen(stages[0])).toBe(true);
  });
});

describe('runtime validation', () => {
  const copy = () => JSON.parse(JSON.stringify(order));
  const invalid: [string, (data: ReturnType<typeof copy>) => void][] = [
    [
      'duplicate id',
      (d) => {
        d.items[1].id = 1;
      },
    ],
    [
      'incorrect total',
      (d) => {
        d.totalKopecks++;
      },
    ],
    [
      'incorrect row amount',
      (d) => {
        d.items[0].lineTotalKopecks++;
      },
    ],
    [
      'incorrect processed count',
      (d) => {
        d.processedCount = 10;
      },
    ],
    [
      'incorrect row count',
      (d) => {
        d.totalCount = 9;
      },
    ],
    [
      'pending zero price',
      (d) => {
        d.items[9].unitPriceKopecks = 0;
      },
    ],
    [
      'pending supplier',
      (d) => {
        d.items[9].supplierName = 'Not matched';
      },
    ],
    [
      'matched missing price',
      (d) => {
        d.items[0].unitPriceKopecks = null;
      },
    ],
    [
      'missing field',
      (d) => {
        delete d.items[9].shippingEta;
      },
    ],
    [
      'fractional kopecks',
      (d) => {
        d.items[0].unitPriceKopecks = 2.5;
      },
    ],
    [
      'negative quantity',
      (d) => {
        d.items[0].quantity = -1;
      },
    ],
    [
      'unsafe integer',
      (d) => {
        d.items[0].unitPriceKopecks = Number.MAX_SAFE_INTEGER + 1;
      },
    ],
    [
      'unsafe product',
      (d) => {
        d.items[0].unitPriceKopecks = Number.MAX_SAFE_INTEGER;
      },
    ],
    [
      'invalid status',
      (d) => {
        d.items[0].status = 'unknown';
      },
    ],
    [
      'invalid invoice path',
      (d) => {
        d.invoice.url = 'https://example.com/pay';
      },
    ],
    [
      'non-training invoice',
      (d) => {
        d.invoice.isTraining = false;
      },
    ],
    [
      'wrong currency',
      (d) => {
        d.currency = 'USD';
      },
    ],
  ];
  it.each(invalid)('rejects %s', (_name, mutate) => {
    const data = copy();
    mutate(data);
    expect(() => validateOrder(data)).toThrow();
  });
  it('validates without mutating or sharing input records', () => {
    const data = copy();
    const result = validateOrder(data);
    data.items[0].clientName = 'changed';
    expect(result.items[0].clientName).toBe(order.items[0].clientName);
    expect(Object.isFrozen(data.items[0])).toBe(false);
  });
  it('rejects unknown runtime stages rather than showing a bill', () => {
    expect(() => getView('unknown' as Stage)).toThrow();
  });
});

describe('money formatting', () => {
  const normalize = (value: string) => value.replace(/[\u00a0\u202f]/g, ' ');
  it('formats rubles and exact fractional kopecks', () => {
    expect(normalize(moneyText(13178600))).toBe('131 786 ₽');
    expect(normalize(moneyText(123456))).toBe('1 234,56 ₽');
    expect(normalize(moneyText(1))).toBe('0,01 ₽');
    expect(normalize(moneyText(0))).toBe('0 ₽');
    expect(normalize(moneyText(Number.MAX_SAFE_INTEGER))).toBe(
      '90 071 992 547 409,91 ₽',
    );
  });
  it('rejects invalid and negative amounts', () => {
    for (const v of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
      expect(() => moneyText(v)).toThrow();
  });
});

describe('stage copy follows validated counts (AUD2-03)', () => {
  // Substitute only the input boundary, not the model or the published fixture.
  it.each([
    {
      matched: 10,
      pending: 0,
      total: 10,
      progress: 'Подобрано 10 из 10 позиций.',
      expected: 'Подбор завершён.',
    },
    {
      matched: 9,
      pending: 1,
      total: 10,
      progress: 'Подобрано 9 из 10 позиций.',
      expected: 'В подборе: 1 позиция.',
    },
    {
      matched: 8,
      pending: 2,
      total: 10,
      progress: 'Подобрано 8 из 10 позиций.',
      expected: 'В подборе: 2 позиции.',
    },
    {
      matched: 0,
      pending: 10,
      total: 10,
      progress: 'Подобрано 0 из 10 позиций.',
      expected: 'В подборе: 10 позиций.',
    },
    {
      matched: 1,
      pending: 2,
      total: 3,
      progress: 'Подобрано 1 из 3 позиций.',
      expected: 'В подборе: 2 позиции.',
    },
    {
      matched: 0,
      pending: 1,
      total: 1,
      progress: 'Подобрано 0 из 1 позиции.',
      expected: 'В подборе: 1 позиция.',
    },
  ])(
    'renders $matched matched / $pending pending',
    async ({ matched, pending, total, progress, expected }) => {
      const items = order.items.slice(0, total).map((item, index) =>
        index < matched
          ? {
              ...order.items[0],
              id: item.id,
              clientName: item.clientName,
              supplierSku: 'SYN-' + item.id,
              quantity: 1,
              unitPriceKopecks: 100,
              lineTotalKopecks: 100,
            }
          : {
              ...item,
              supplierName: null,
              supplierSku: null,
              unitPriceKopecks: null,
              lineTotalKopecks: null,
              shippingEta: null,
              status: 'pending' as const,
            },
      );
      const synthetic = {
        ...order,
        items,
        processedCount: matched,
        totalCount: total,
        totalKopecks: matched * 100,
      };
      vi.resetModules();
      vi.doMock('./data/order.json', () => ({ default: synthetic }));
      try {
        const model = await import('./order');
        expect(model.order.processedCount).toBe(matched);
        expect(model.getView('matching')).toMatchObject({
          matched,
          pending,
          count: total,
        });
        expect(model.stages.map((s) => s.id)).toEqual([
          'received',
          'matching',
          'offer',
          'invoiced',
        ]);
        expect(model.initialStage).toBe('matching');
        expect(model.stages[0].action).toBe('От вас пока ничего не требуется.');
        for (const stage of model.stages.slice(1)) {
          expect(stage.description).toContain(progress);
          expect(stage.description).toContain(expected);
          expect(stage.description + stage.next + stage.action).not.toMatch(
            /оплатите|переведите деньги/i,
          );
          if (matched === 0) {
            expect(stage.description).toContain('Цены ещё не уточнены.');
            expect(stage.action).toBe('От вас пока ничего не требуется.');
            expect(stage.description + stage.next + stage.action).not.toMatch(
              /счёт доступен|скачайте|скачать|предложение готово/i,
            );
          } else if (pending === 0) {
            expect(stage.description + stage.next).not.toMatch(
              /итог может измениться|оставш|продолжим подбор|подбор продолжается/i,
            );
          } else {
            expect(stage.description).toContain('Итог может измениться.');
          }
        }
        if (matched > 0) {
          expect(model.stages[1].action).toContain(
            'предварительный учебный счёт',
          );
          expect(model.stages[2].action).toContain(
            'согласование не отправляется',
          );
          expect(model.stages[3].action).toContain(
            'не предназначен для оплаты',
          );
        }
        expect(Object.isFrozen(model.stages)).toBe(true);
        expect(model.stages.every(Object.isFrozen)).toBe(true);
      } finally {
        vi.doUnmock('./data/order.json');
        vi.resetModules();
      }
    },
  );

  it('keeps published descriptions aligned with the actual immutable view', () => {
    const current = getView('matching');
    for (const stage of stages.slice(1)) {
      expect(stage.description).toContain(
        `Подобрано ${current.matched} из ${current.count} позиций.`,
      );
      expect(stage.description).toContain('В подборе: 1 позиция.');
      expect(stage.description).toContain('Итог может измениться.');
    }
    expect(order.totalKopecks).toBe(13178600);
    expect(getView('received').invoiceAvailable).toBe(false);
  });
});
