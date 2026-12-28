import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advance,
  createSession,
  downloadInvoice,
  getSession,
  addItem,
  editItem,
  removeItem,
  cancelInvoice,
} from './api';
import { snapshotSchema, stageIds, stageLabels, originalPdfSha } from './types';
import type { Snapshot, Stage, Item, HistoryEntry } from './api';
import source from './data/order.json';

const sid = 'a3e4b1ca-9015-4d2f-96a0-02244f8cbcc0';
const other = 'e4c8b170-441f-4814-94e1-b7a4d2a2d707';
const did = 'af39125a-71f9-4ec2-9c0a-ea1d0f9af740';
const at = '2026-12-27T00:00:00Z',
  expiresAt = '2099-01-01T00:00:00Z';
const baseInvoice = { ...source.invoice, isTraining: true as const };
const unavailable = {
  ...baseInvoice,
  number: '',
  filename: '',
  url: '',
  status: 'unavailable' as const,
  documentId: null,
  issuedAt: null,
  totalKopecks: null,
  matched: null,
  sha256: null,
};
const number = 'DEMO-853933-' + did.replace(/-/g, '');
const doc = {
  documentId: did,
  number,
  filename: 'invoice-' + number + '.pdf',
  issuedAt: at,
  revision: 2,
  totalKopecks: 13178600,
  matched: 9,
  sha256: 'a'.repeat(64),
  cancelledAt: null,
};
function fixture(stage: Stage = 'matching', sessionId = sid): Snapshot {
  const i = stageIds.indexOf(stage),
    received = i === 0,
    issued = i >= 2,
    paid = i >= 3;
  const items: Item[] = source.items.map((row) => ({
    ...row,
    sourceId: row.id,
    status: row.status === 'matched' ? 'matched' : 'pending',
    ...(received
      ? {
          supplierName: null,
          supplierSku: null,
          unitPriceKopecks: null,
          lineTotalKopecks: null,
          shippingEta: null,
          status: 'pending' as const,
        }
      : {}),
  }));
  const history: HistoryEntry[] = [
    {
      revision: 0,
      stage: 'received',
      at,
      type: 'created',
      details: { initialStage: 'received', count: 10 },
    },
  ];
  if (i >= 1)
    history.push({
      revision: 1,
      stage: 'matching',
      at,
      type: 'stage_changed',
      details: {
        from: 'received',
        to: 'matching',
        importedOfferItemIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
      },
    });
  if (issued)
    history.push({
      revision: 2,
      stage: 'invoiced',
      at,
      type: 'invoice_issued',
      details: {
        from: 'matching',
        to: 'invoiced',
        documentId: did,
        number,
        totalKopecks: 13178600,
        matched: 9,
      },
    });
  for (let j = 3; j <= i; j++)
    history.push({
      revision: j,
      stage: stageIds[j],
      at,
      type: 'stage_changed',
      details: {
        from: stageIds[j - 1],
        to: stageIds[j],
        documentId: did,
        totalKopecks: 13178600,
        matched: 9,
      },
    });
  return {
    sessionId,
    orderNumber: source.number,
    payer: { ...source.payer, isFictional: true },
    invoice: received
      ? unavailable
      : issued
        ? {
            ...baseInvoice,
            status: 'issued',
            documentId: did,
            number,
            filename: doc.filename,
            url: '/api/v2/sessions/' + sessionId + '/invoice',
            issuedAt: at,
            totalKopecks: 13178600,
            matched: 9,
            sha256: doc.sha256,
          }
        : {
            ...baseInvoice,
            status: 'preliminary',
            filename: 'invoice-demo.pdf',
            url: '/materials/invoice-demo.pdf',
            documentId: null,
            issuedAt: null,
            totalKopecks: 13178600,
            matched: 9,
            sha256: originalPdfSha,
          },
    stage,
    revision: i,
    expiresAt,
    stages: stageIds.map((id) => ({
      id,
      label: stageLabels[id],
      description: 'Описание',
      next: 'Далее',
      action: 'Действие',
    })),
    view: {
      items,
      count: 10,
      matched: received ? 0 : 9,
      pending: received ? 10 : 1,
      totalKopecks: received ? null : 13178600,
      invoiceAvailable: !received,
      paymentStatus: received ? 'not_invoiced' : paid ? 'paid' : 'unpaid',
      paymentLabel: received
        ? 'Счёта ещё нет'
        : paid
          ? 'Оплачено'
          : 'Не оплачено',
      paidKopecks: paid ? 13178600 : null,
      fulfillmentStatus:
        i === 5 ? 'shipped' : i === 4 ? 'preparing' : 'not_started',
    },
    history,
    documents: issued ? [{ ...doc }] : [],
  };
}
function matchingEdited(): Snapshot {
  const s = fixture();
  const before = s.view.items[0];
  const after = {
    ...before,
    quantity: before.quantity + 1,
    lineTotalKopecks: before.lineTotalKopecks! + before.unitPriceKopecks!,
  };
  s.view.items[0] = after;
  s.view.totalKopecks = s.view.totalKopecks! + before.unitPriceKopecks!;
  s.invoice = unavailable;
  s.view.invoiceAvailable = false;
  s.revision = 2;
  s.history.push({
    revision: 2,
    stage: 'matching',
    at,
    type: 'item_updated',
    details: { itemId: before.id, before, after },
  });
  return s;
}
function cancelled(): Snapshot {
  const s = fixture('invoiced');
  s.stage = 'matching';
  s.revision = 3;
  s.invoice = unavailable;
  s.view.invoiceAvailable = false;
  s.documents[0].cancelledAt = at;
  s.history.push({
    revision: 3,
    stage: 'matching',
    at,
    type: 'invoice_cancelled',
    details: { from: 'invoiced', to: 'matching', documentId: did, number },
  });
  return s;
}
function respond(body: unknown, status = 200) {
  const f = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());
describe('v2 HTTP consumer', () => {
  it.each(stageIds)(
    'validates %s and sends authenticated GET',
    async (stage) => {
      const f = respond(fixture(stage));
      expect((await getSession(sid, 'reader')).stage).toBe(stage);
      expect(f).toHaveBeenCalledOnce();
      expect(f.mock.calls[0][0]).toBe('/api/v2/sessions/' + sid);
      expect(f.mock.calls[0][1]).toMatchObject({
        headers: { Authorization: 'Bearer reader' },
        cache: 'no-store',
        redirect: 'error',
      });
      expect(f.mock.calls[0][1].method).toBeUndefined();
    },
  );
  it('rejects foreign identity, old seven-stage response, malformed response', async () => {
    respond(fixture('received', other));
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
    respond({ ...fixture(), stage: 'offer' });
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
    respond({ garbage: true });
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
  });
  it('validates arithmetic, source identity, null pending, payment, history and document consistency', () => {
    for (const alter of [
      (s: Snapshot) => {
        s.view.totalKopecks = 0;
      },
      (s: Snapshot) => {
        s.view.items[9] = { ...s.view.items[9], unitPriceKopecks: 0 };
      },
      (s: Snapshot) => {
        s.view.paidKopecks = 1;
      },
      (s: Snapshot) => {
        s.view.fulfillmentStatus = 'shipped';
      },
      (s: Snapshot) => {
        s.view.items[1] = { ...s.view.items[1], id: 1 };
      },
      (s: Snapshot) => {
        s.view.items[1] = { ...s.view.items[1], sourceId: 99 };
      },
      (s: Snapshot) => {
        s.stages.pop();
      },
      (s: Snapshot) => {
        s.history.pop();
      },
      (s: Snapshot) => {
        s.invoice.sha256 = 'a'.repeat(64);
      },
    ]) {
      const s = fixture();
      alter(s);
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    }
    const s = fixture('paid');
    s.documents[0].totalKopecks = 0;
    expect(snapshotSchema.safeParse(s).success).toBe(false);
  });
  it('accepts same-stage edits and cancellation rather than treating revision as stage index', () => {
    expect(snapshotSchema.safeParse(matchingEdited()).success).toBe(true);
    expect(snapshotSchema.safeParse(cancelled()).success).toBe(true);
    const s = cancelled();
    s.invoice = fixture().invoice;
    s.view.invoiceAvailable = true;
    expect(snapshotSchema.safeParse(s).success).toBe(false);
  });
  it('validates empty order and explicit zero price', () => {
    const s = fixture('received');
    s.view = { ...s.view, items: [], count: 0, pending: 0 };
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    const e = matchingEdited();
    e.view.items = e.view.items.map((i) =>
      i.status === 'matched'
        ? { ...i, unitPriceKopecks: 0, lineTotalKopecks: 0 }
        : i,
    );
    e.view.totalKopecks = 0;
    expect(snapshotSchema.safeParse(e).success).toBe(true);
  });
  it('creates selected stage and rejects duplicated credentials', async () => {
    const snapshot = fixture('received');
    const result = {
      sessionId: sid,
      readerToken: 'reader',
      employeeToken: 'employee',
      expiresAt,
      snapshot,
    };
    const f = respond(result, 201);
    expect((await createSession('received')).snapshot.stage).toBe('received');
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"initialStage":"received"}',
    });
    respond({ ...result, employeeToken: 'reader' }, 201);
    await expect(createSession('received')).rejects.toMatchObject({
      status: 502,
    });
  });
  it('advance/cancel use expectedRevision and explicit confirmation, reject skipped revisions', async () => {
    const f = respond(fixture('paid'));
    await advance(sid, 'employee', 2, true);
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      body: '{"expectedRevision":2,"confirmed":true}',
    });
    const g = respond(cancelled());
    await cancelInvoice(sid, 'employee', 2);
    expect(g.mock.calls[0][0]).toContain('/invoice/cancel');
    expect(g.mock.calls[0][1].body).toBe(
      '{"expectedRevision":2,"confirmed":true}',
    );
    respond(fixture('shipped'));
    await expect(advance(sid, 'employee', 1)).rejects.toMatchObject({
      status: 502,
    });
  });
  it('CRUD method, payload, revision and legal no-op', async () => {
    const s = matchingEdited();
    const f = respond(s);
    await editItem(sid, 'employee', 1, { quantity: 9, offer: null }, 1);
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'PATCH',
      body: '{"quantity":9,"offer":null,"expectedRevision":1}',
    });
    respond(fixture());
    expect((await editItem(sid, 'employee', 1, {}, 1)).revision).toBe(1);
    const g = respond(s);
    await addItem(
      sid,
      'employee',
      { clientName: 'Товар', quantity: 1, unit: 'шт' },
      1,
    );
    expect(g.mock.calls[0][0]).toContain('/items');
    expect(g.mock.calls[0][1].method).toBe('POST');
    const h = respond(s);
    await removeItem(sid, 'employee', 1, 1);
    expect(h.mock.calls[0][0]).toContain('/items/1?expectedRevision=1');
    expect(h.mock.calls[0][1].method).toBe('DELETE');
  });
  it.each([401, 403, 404, 409, 422, 429, 503])(
    'surfaces HTTP %s without retry',
    async (status) => {
      const f = respond(
        { detail: { code: 'TEST_ERROR', message: 'internal' } },
        status,
      );
      await expect(advance(sid, 'employee', 1)).rejects.toMatchObject({
        status,
        code: 'TEST_ERROR',
      });
      expect(f).toHaveBeenCalledOnce();
    },
  );
  it('aborts read', async () => {
    const c = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            ),
          ),
      ),
    );
    const p = getSession(sid, 'reader', c.signal);
    c.abort();
    await expect(p).rejects.toMatchObject({ status: 0, code: 'ABORTED' });
  });
  it('blocks unavailable PDF, missing capability, wrong MIME and SHA', async () => {
    const f = respond({});
    await expect(downloadInvoice(fixture('received'))).rejects.toMatchObject({
      status: 409,
    });
    await expect(downloadInvoice(fixture())).rejects.toMatchObject({
      status: 401,
    });
    expect(f).not.toHaveBeenCalled();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('not pdf', { headers: { 'Content-Type': 'text/html' } }),
        ),
    );
    await expect(downloadInvoice(fixture(), 'reader')).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_PDF',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('%PDF-fake', {
          headers: { 'Content-Type': 'application/pdf' },
        }),
      ),
    );
    await expect(
      downloadInvoice(fixture('invoiced'), 'reader'),
    ).rejects.toMatchObject({ status: 502, code: 'INVALID_PDF' });
  });
});
