import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSession,
  getSession,
  startSelection,
  selectProduct,
  issueInvoice,
  batchAction,
  resetSession,
  downloadInvoice,
} from './api';
import { snapshotSchema, plannedDate } from './types';
import type { Snapshot, Document, WarehouseId } from './api';
import source from './data/order.json';
const sid = 'a3e4b1ca-9015-4d2f-96a0-02244f8cbcc0',
  other = 'e4c8b170-441f-4814-94e1-b7a4d2a2d707',
  did = 'af39125a-71f9-4ec2-9c0a-ea1d0f9af740';
const at = '2026-12-25T10:00:00Z',
  expiresAt = '2099-01-01T00:00:00Z';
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
const stores = ['main', 'remote'] as const;
function fixture(
  stage: 'received' | 'matching' = 'matching',
  sessionId = sid,
): Snapshot {
  const matching = stage === 'matching';
  const catalogue = source.items.map((i) => ({
    id: i.id,
    clientName: i.clientName,
    requestedQuantity: i.quantity,
    supplierName: i.supplierName ?? 'Тройник ПВХ переходной DN160/110, 45°',
    supplierSku: i.supplierSku ?? 'DEMO-010',
    unit: i.unit,
    unitPriceKopecks: i.unitPriceKopecks ?? 125000,
    syntheticOffer: i.id === 10,
  }));
  const items: Snapshot['view']['items'] = catalogue.map((p, i) => {
    const q = matching && i < 9 ? p.requestedQuantity : 0;
    return {
      id: p.id,
      sourceId: p.id,
      clientName: p.clientName,
      requestedQuantity: p.requestedQuantity,
      targetQuantity: p.requestedQuantity,
      quantity: q || p.requestedQuantity,
      unit: p.unit,
      supplierName: q ? p.supplierName : null,
      supplierSku: q ? p.supplierSku : null,
      unitPriceKopecks: q ? p.unitPriceKopecks : null,
      lineTotalKopecks: q ? q * p.unitPriceKopecks : null,
      status: q ? 'matched' : 'pending',
      excluded: false,
      selectedQuantity: q,
      reservedQuantity: q,
      invoicedQuantity: 0,
      paidQuantity: 0,
      shippedQuantity: 0,
      remainingQuantity: p.requestedQuantity,
      unselectedQuantity: p.requestedQuantity - q,
      allocations: stores.map((warehouseId, j) => ({
        warehouseId,
        onHand: seeds[i][j],
        reserved: j === 0 ? q : 0,
        available: seeds[i][j] - (j === 0 ? q : 0),
        draft: j === 0 ? q : 0,
        committed: 0,
        shipped: 0,
      })),
      shippingEta: q ? 'Основной склад: 1 раб. дн. после оплаты' : null,
    };
  });
  return {
    sessionId,
    orderNumber: source.number,
    payer: { ...source.payer, isFictional: true },
    stage,
    revision: 0,
    expiresAt,
    endedAt: null,
    warehouses: [
      { id: 'main', name: 'Основной склад', leadBusinessDays: 1 },
      { id: 'remote', name: 'Удалённый склад', leadBusinessDays: 5 },
    ],
    catalogue,
    documents: [],
    view: {
      items,
      matched: matching ? 9 : 0,
      pending: matching ? 1 : 10,
      excluded: 0,
      count: 10,
      totalKopecks: matching ? 13178600 : null,
      selectedKopecks: matching ? 13178600 : 0,
      reservedKopecks: matching ? 13178600 : 0,
      invoicedKopecks: 0,
      paidKopecks: 0,
      shippedKopecks: 0,
      selectedQuantity: matching ? 102 : 0,
      reservedQuantity: matching ? 102 : 0,
      invoicedQuantity: 0,
      paidQuantity: 0,
      shippedQuantity: 0,
      fulfilledPositions: 0,
      complete: false,
      partial: false,
      statusLabel: matching ? 'Подбираем товары' : 'Заявка получена',
      invoiceAvailable: false,
    },
    history: [
      {
        revision: 0,
        stage,
        at,
        type: 'created',
        details: { initialStage: stage },
      },
    ],
    movements: items
      .filter((i) => i.selectedQuantity > 0)
      .map((i) => ({
        id: '00000000-0000-4000-8000-' + String(i.id).padStart(12, '0'),
        productId: i.id,
        warehouseId: 'main',
        revision: 0,
        at,
        type: 'reserve',
        quantity: i.selectedQuantity,
        before: {
          onHand: i.allocations[0].onHand,
          reserved: 0,
          draft: 0,
          available: i.allocations[0].onHand,
        },
        after: {
          onHand: i.allocations[0].onHand,
          reserved: i.selectedQuantity,
          draft: i.selectedQuantity,
          available: i.allocations[0].available,
        },
        documentId: null,
      })),
  };
}
function issued(): Snapshot {
  const s = fixture(),
    number = 'DEMO-853933-MAIN-' + did.replace(/-/g, '');
  const lines = s.catalogue.slice(0, 9).map((p) => ({
    id: p.id,
    clientName: p.clientName,
    supplierName: p.supplierName,
    supplierSku: p.supplierSku,
    quantity: p.requestedQuantity,
    unit: p.unit,
    unitPriceKopecks: p.unitPriceKopecks,
    lineTotalKopecks: p.requestedQuantity * p.unitPriceKopecks,
    shippingEta: '1 раб. дн. после оплаты',
    warehouseId: 'main' as WarehouseId,
    leadBusinessDays: 1,
  }));
  const d: Document = {
    documentId: did,
    number,
    filename: 'invoice-' + number + '.pdf',
    url: '/api/v3/sessions/' + sid + '/invoices/' + did,
    warehouseId: 'main',
    stage: 'invoiced',
    revision: 1,
    issuedAt: at,
    paidAt: null,
    preparingAt: null,
    shippedAt: null,
    cancelledAt: null,
    plannedDate: null,
    totalKopecks: 13178600,
    sha256: 'a'.repeat(64),
    lines,
  };
  s.documents = [d];
  s.stage = 'invoiced';
  s.revision = 1;
  s.history.push({
    revision: 1,
    stage: 'invoiced',
    at,
    type: 'invoice_issued',
    details: {
      documentId: did,
      warehouseId: 'main',
      number,
      totalKopecks: d.totalKopecks,
      lines,
    },
  });
  for (const i of s.view.items.slice(0, 9)) {
    const a = i.allocations[0],
      q = a.draft,
      before = {
        onHand: a.onHand,
        reserved: a.reserved,
        draft: a.draft,
        available: a.available,
      };
    a.committed = q;
    a.draft = 0;
    i.invoicedQuantity = q;
    s.movements.push({
      id: '00000001-0000-4000-8000-' + String(i.id).padStart(12, '0'),
      productId: i.id,
      warehouseId: 'main',
      revision: 1,
      at,
      type: 'commit',
      quantity: q,
      before,
      after: { ...before, draft: 0 },
      documentId: did,
    });
  }
  Object.assign(s.view, {
    invoicedKopecks: 13178600,
    invoicedQuantity: 102,
    invoiceAvailable: true,
    statusLabel: 'Счёт выставлен',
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
describe('v3 warehouse consumer contract', () => {
  it.each(['received', 'matching'] as const)(
    'validates %s and authenticated GET',
    async (stage) => {
      const f = respond(fixture(stage));
      expect((await getSession(sid, 'reader')).stage).toBe(stage);
      expect(f.mock.calls[0][0]).toBe('/api/v3/sessions/' + sid);
      expect(f.mock.calls[0][1]).toMatchObject({
        headers: { Authorization: 'Bearer reader' },
        cache: 'no-store',
        redirect: 'error',
      });
    },
  );
  it('accepts issued document and validates frozen totals', () => {
    expect(snapshotSchema.safeParse(issued()).success).toBe(true);
    const s = issued();
    s.documents[0].totalKopecks++;
    expect(snapshotSchema.safeParse(s).success).toBe(false);
  });
  it('rejects invalid identity, legacy version and malformed DTO', async () => {
    respond(fixture('matching', other));
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
    respond({ ...fixture(), invoice: {} });
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
    respond({ garbage: true });
    await expect(getSession(sid, 'reader')).rejects.toMatchObject({
      status: 502,
    });
  });
  it('rejects stock/sum/source/ledger/document drift', () => {
    for (const alter of [
      (s: Snapshot) => {
        s.view.totalKopecks = 0;
      },
      (s: Snapshot) => {
        s.view.items[0].allocations[0].available++;
      },
      (s: Snapshot) => {
        s.view.items[0].sourceId = 2;
      },
      (s: Snapshot) => {
        s.view.items[9].unitPriceKopecks = 0;
      },
      (s: Snapshot) => {
        s.view.shippedKopecks = 1;
      },
      (s: Snapshot) => {
        s.view.partial = true;
      },
      (s: Snapshot) => {
        s.movements.pop();
      },
      (s: Snapshot) => {
        s.history.pop();
      },
      (s: Snapshot) => {
        s.view.items[0].allocations[0].reserved = 61;
      },
      (s: Snapshot) => {
        s.view.items[0].selectedQuantity++;
      },
    ]) {
      const s = fixture();
      alter(s);
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    }
  });
  it('validates UTC weekday planning', () => {
    expect(plannedDate(at, 1)).toBe('2026-12-28');
    expect(plannedDate(at, 5)).toBe('2027-01-01');
  });
  it('creation and reset exact envelope, endpoint and revision', async () => {
    const result = {
      sessionId: sid,
      readerToken: 'reader',
      employeeToken: 'employee',
      expiresAt,
      snapshot: fixture('matching'),
    };
    const f = respond(result, 201);
    await createSession('matching');
    expect(f.mock.calls[0][1].body).toBe('{"initialStage":"matching"}');
    respond({ ...result, employeeToken: 'reader' }, 201);
    await expect(createSession('matching')).rejects.toMatchObject({
      status: 502,
    });
    const g = respond(
      { ...result, sessionId: other, snapshot: fixture('received', other) },
      201,
    );
    expect((await resetSession(sid, 'employee', 7)).sessionId).toBe(other);
    expect(g.mock.calls[0][0]).toBe('/api/v3/sessions/' + sid + '/reset');
    expect(g.mock.calls[0][1].body).toBe(
      '{"expectedRevision":7,"confirmed":true}',
    );
  });
  it('selection full draft, equal revision no-op and safe endpoints', async () => {
    const f = respond(fixture());
    await selectProduct(
      sid,
      'employee',
      1,
      {
        targetQuantity: 8,
        excluded: false,
        allocations: [{ warehouseId: 'main', quantity: 8 }],
      },
      0,
    );
    expect(f.mock.calls[0][0]).toBe(
      '/api/v3/sessions/' + sid + '/items/1/selection',
    );
    expect(f.mock.calls[0][1]).toMatchObject({
      method: 'PUT',
      body: '{"targetQuantity":8,"excluded":false,"allocations":[{"warehouseId":"main","quantity":8}],"expectedRevision":0}',
    });
    const g = respond(issued());
    await issueInvoice(sid, 'employee', 'main', 0);
    expect(g.mock.calls[0][1].body).toBe(
      '{"expectedRevision":0,"warehouseId":"main"}',
    );
    respond(fixture());
    await expect(startSelection(sid, 'employee', 0)).rejects.toMatchObject({
      status: 502,
    });
  });
  it.each([401, 403, 404, 409, 422, 429, 503])(
    'surfaces HTTP %s without replay',
    async (status) => {
      const f = respond({ detail: { code: 'TEST_ERROR' } }, status);
      await expect(
        batchAction(sid, 'employee', did, 'ship', 1, true),
      ).rejects.toMatchObject({ status, code: 'TEST_ERROR' });
      expect(f).toHaveBeenCalledOnce();
      expect(f.mock.calls[0][0]).toBe(
        '/api/v3/sessions/' + sid + '/invoices/' + did + '/action',
      );
      expect(f.mock.calls[0][1].body).toBe(
        '{"expectedRevision":1,"action":"ship","confirmed":true}',
      );
    },
  );
  it('aborts read', async () => {
    const c = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) =>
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
  it('blocks foreign/cancelled PDF and missing token before fetch, wrong MIME and SHA', async () => {
    const s = issued(),
      d = s.documents[0],
      f = respond({});
    await expect(
      downloadInvoice(s, { ...d, documentId: other }, 'reader'),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      downloadInvoice(s, { ...d, stage: 'cancelled' }, 'reader'),
    ).rejects.toMatchObject({ status: 409 });
    await expect(downloadInvoice(s, d, '')).rejects.toMatchObject({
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
    await expect(downloadInvoice(s, d, 'reader')).rejects.toMatchObject({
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
    await expect(downloadInvoice(s, d, 'reader')).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_PDF',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            documentId: d.documentId,
            filename: d.filename,
            sha256: d.sha256,
            contentBase64: btoa('%PDF-fake'),
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );
    await expect(downloadInvoice(s, d, 'reader')).rejects.toMatchObject({
      status: 502,
      code: 'INVALID_PDF',
    });
  });
});
