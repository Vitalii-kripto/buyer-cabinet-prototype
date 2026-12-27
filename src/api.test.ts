import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advance,
  createSession,
  downloadInvoice,
  getDemo,
  getSession,
} from './api';
import { snapshotSchema } from './types';
import type { Snapshot, Stage } from './api';
import source from './data/order.json';

const ids = [
  'received',
  'matching',
  'offer',
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
const labels = [
  'Заявка получена',
  'Подбираем товары',
  'Предложение готово',
  'Счёт выставлен',
  'Оплата получена',
  'Готовим к отгрузке',
  'Товары отгружены',
];
const sid = 'a3e4b1ca-9015-4d2f-96a0-02244f8cbcc0';
const another = 'e4c8b170-441f-4814-94e1-b7a4d2a2d707';
const expiresAt = '2027-01-01T01:00:00Z';
function fixture(
  stage: Stage = 'matching',
  sessionId: string | null = null,
): Snapshot {
  const i = ids.indexOf(stage),
    received = i === 0,
    paid = i >= 4;
  return {
    sessionId,
    orderNumber: source.number,
    payer: { ...source.payer, isFictional: true },
    invoice: {
      ...source.invoice,
      filename: 'invoice-demo.pdf',
      url: '/materials/invoice-demo.pdf',
      isTraining: true,
    },
    stage,
    revision: sessionId ? i : 0,
    expiresAt: sessionId ? expiresAt : null,
    stages: ids.map((id, j) => ({
      id,
      label: labels[j],
      description: 'Описание',
      next: 'Далее',
      action: 'Действие',
    })),
    view: {
      items: source.items.map((item) =>
        received
          ? {
              ...item,
              status: 'pending',
              supplierName: null,
              supplierSku: null,
              unitPriceKopecks: null,
              lineTotalKopecks: null,
              shippingEta: null,
            }
          : {
              ...item,
              status: item.status === 'matched' ? 'matched' : 'pending',
            },
      ),
      count: 10,
      matched: received ? 0 : 9,
      pending: received ? 10 : 1,
      totalKopecks: received ? null : 13178600,
      invoiceAvailable: !received,
      paymentStatus: received ? 'not_invoiced' : paid ? 'paid' : 'unpaid',
      paymentLabel: received
        ? 'Счёта ещё нет'
        : paid
          ? 'Оплачено (демо)'
          : 'Не оплачено',
      paidKopecks: paid ? 13178600 : null,
      fulfillmentStatus:
        i === 6 ? 'shipped' : i === 5 ? 'preparing' : 'not_started',
    },
    history: sessionId
      ? ids.slice(0, i + 1).map((s, revision) => ({
          stage: s,
          revision,
          at: '2026-12-27T00:00:00Z',
        }))
      : [],
  };
}
function respond(body: unknown, status = 200) {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
afterEach(() => vi.unstubAllGlobals());

describe('HTTP API consumer contract', () => {
  it.each(ids)(
    'validates real shape semantics and GET-only request for %s',
    async (stage) => {
      const fetcher = respond(fixture(stage));
      const s = await getDemo(stage);
      expect(s.stage).toBe(stage);
      expect(s.view.items).toHaveLength(10);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0][0]).toBe('/api/v1/demo?stage=' + stage);
      expect(fetcher.mock.calls[0][1]).toMatchObject({
        cache: 'no-store',
        redirect: 'error',
      });
      expect(fetcher.mock.calls[0][1].method).toBeUndefined();
    },
  );
  it('rejects wrong stage despite HTTP 200', async () => {
    respond(fixture('offer'));
    await expect(getDemo('matching')).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_RESPONSE',
    });
  });
  it('rejects inconsistent financial total, pending zero price, paid/fulfillment mismatch and duplicate ID', () => {
    for (const modify of [
      (s: Snapshot) => {
        s.view.totalKopecks = 0;
      },
      (s: Snapshot) => {
        s.view.items[9] = { ...s.view.items[9], unitPriceKopecks: 0 };
      },
      (s: Snapshot) => {
        s.view.paidKopecks = 13178600;
      },
      (s: Snapshot) => {
        s.view.fulfillmentStatus = 'shipped';
      },
      (s: Snapshot) => {
        s.view.items[1] = { ...s.view.items[1], id: 1 };
      },
      (s: Snapshot) => {
        s.stages.pop();
      },
      (s: Snapshot) => {
        s.history.push({ revision: 0, stage: 'matching', at: expiresAt });
      },
    ]) {
      const s = fixture();
      modify(s);
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    }
  });
  it('never substitutes fixture on malformed JSON or 503', async () => {
    respond({ garbage: true });
    await expect(getDemo('matching')).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_RESPONSE',
    });
    respond({ detail: { code: 'DB_UNAVAILABLE', message: 'internal' } }, 503);
    await expect(getDemo('matching')).rejects.toMatchObject({
      status: 503,
      code: 'DB_UNAVAILABLE',
    });
  });
  it('sends the provided reader capability in header, rejects foreign session identity', async () => {
    const f = respond(fixture('received', sid));
    await getSession(sid, 'test-reader');
    expect(f.mock.calls[0][0]).toBe('/api/v1/sessions/' + sid);
    expect(f.mock.calls[0][1].headers).toEqual({
      Authorization: 'Bearer test-reader',
    });
    respond(fixture('received', another));
    await expect(getSession(sid, 'test-reader')).rejects.toMatchObject({
      status: 502,
    });
  });
  it('creates only explicitly selected stage and validates credentials and session binding', async () => {
    const snapshot = fixture('received', sid);
    const result = {
      sessionId: sid,
      readerToken: 'test-reader',
      employeeToken: 'test-employee',
      expiresAt,
      snapshot,
    };
    const f = respond(result, 201);
    expect((await createSession('received')).snapshot.stage).toBe('received');
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"initialStage":"received"}',
    });
    respond({ ...result, employeeToken: 'test-reader' }, 201);
    await expect(createSession('received')).rejects.toMatchObject({
      status: 502,
    });
  });
  it('advances by revision only with employee capability and rejects skipped revision', async () => {
    const f = respond(fixture('matching', sid));
    await advance(sid, 'test-employee', 0);
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"expectedRevision":0}',
      headers: { Authorization: 'Bearer test-employee' },
    });
    respond(fixture('offer', sid));
    await expect(advance(sid, 'test-employee', 0)).rejects.toMatchObject({
      status: 502,
    });
  });
  it.each([401, 403, 404, 409, 422, 429, 503])(
    'surfaces HTTP %s without automatic mutation retry',
    async (status) => {
      const f = respond(
        { detail: { code: 'TEST_ERROR', message: 'untrusted' } },
        status,
      );
      await expect(advance(sid, 'test-employee', 0)).rejects.toMatchObject({
        status,
        code: 'TEST_ERROR',
      });
      expect(f).toHaveBeenCalledOnce();
    },
  );
  it('aborts an in-flight read and never returns a stale result', async () => {
    const c = new AbortController();
    const f = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    vi.stubGlobal('fetch', f);
    const pending = getDemo('matching', c.signal);
    c.abort();
    await expect(pending).rejects.toMatchObject({ status: 0, code: 'ABORTED' });
  });
  it('rejects received PDF before request, missing capability and invalid media', async () => {
    const f = respond({});
    await expect(downloadInvoice(fixture('received'))).rejects.toMatchObject({
      status: 409,
    });
    expect(f).not.toHaveBeenCalled();
    await expect(
      downloadInvoice(fixture('matching', sid)),
    ).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('not pdf', { headers: { 'Content-Type': 'text/html' } }),
        ),
    );
    await expect(downloadInvoice(fixture('matching'))).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_PDF',
    });
  });
});
