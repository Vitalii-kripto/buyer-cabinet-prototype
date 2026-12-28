import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import InvoiceSummary from './components/InvoiceSummary';
import StatusOverview from './components/StatusOverview';
import Positions from './components/Positions';
import {
  createSession,
  getSession,
  startSelection,
  selectProduct,
  issueInvoice,
  issueSelectedInvoice,
  batchAction,
  resetSession,
  downloadInvoice,
} from './api';
import {
  snapshotSchema,
  plannedDate,
  warehouseOccupied,
  documentParts,
} from './types';
import type {
  Snapshot,
  Document,
  WarehouseId,
  SelectedDocument,
  FulfillmentPart,
  InvoiceSelectionItem,
} from './api';
import source from './data/order.json';
import {
  sourceEta,
  offerEta,
  offerLead,
  documentTerms,
  allocationTerms,
  maxDocumentLead,
} from './delivery-terms';
import { costCopy, buyerNextStep, orderSteps } from './presentation';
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

function currentTerms(s: Snapshot) {
  for (const d of s.documents)
    for (const l of d.lines) {
      l.shippingEta = offerEta(l.id);
      l.leadBusinessDays = offerLead(l.id);
    }
  for (const e of s.history)
    if (e.type === 'invoice_issued')
      e.details.lines = structuredClone(
        s.documents.find((d) => d.documentId === e.details.documentId)!.lines,
      );
  for (const i of s.view.items)
    i.shippingEta =
      s.warehouses
        .flatMap((w) => {
          const terms = allocationTerms(i, w.id, s.documents);
          return terms.length ? [w.name + ': ' + terms.join(', ')] : [];
        })
        .join('; ') || null;
  return s;
}
function pay(s: Snapshot) {
  const d = s.documents[0];
  d.stage = 'paid';
  d.paidAt = at;
  d.plannedDate = plannedDate(at, maxDocumentLead(d));
  s.stage = 'paid';
  s.revision++;
  s.view.paidKopecks = d.totalKopecks;
  s.view.paidQuantity = s.view.invoicedQuantity;
  s.view.statusLabel = 'Оплата получена';
  for (const i of s.view.items) i.paidQuantity = i.invoicedQuantity;
  s.history.push({
    revision: s.revision,
    stage: 'paid',
    at,
    type: 'payment_recorded',
    details: {
      documentId: d.documentId,
      warehouseId: d.warehouseId!,
      from: 'invoiced',
      to: 'paid',
      totalKopecks: d.totalKopecks,
    },
  });
  return s;
}
function tenthIssued(): Snapshot {
  const s = fixture('received'),
    i = s.view.items[9],
    p = s.catalogue[9],
    a = i.allocations[1],
    q = 4;
  const before = {
    targetQuantity: 4,
    excluded: false,
    allocations: [
      { warehouseId: 'main' as const, quantity: 0 },
      { warehouseId: 'remote' as const, quantity: 0 },
    ],
  };
  const after = {
    ...before,
    allocations: [
      { warehouseId: 'main' as const, quantity: 0 },
      { warehouseId: 'remote' as const, quantity: q },
    ],
  };
  Object.assign(i, {
    quantity: q,
    status: 'matched',
    selectedQuantity: q,
    reservedQuantity: q,
    invoicedQuantity: q,
    unselectedQuantity: 0,
    supplierName: p.supplierName,
    supplierSku: p.supplierSku,
    unitPriceKopecks: p.unitPriceKopecks,
    lineTotalKopecks: q * p.unitPriceKopecks,
    shippingEta: 'Удалённый склад: 5 раб. дн. после оплаты',
  });
  const b = { onHand: 30, reserved: 0, draft: 0, available: 30 },
    r = { onHand: 30, reserved: q, draft: q, available: 26 },
    committed = { ...r, draft: 0 };
  Object.assign(a, { ...committed, committed: q });
  const number = 'DEMO-853933-REMOTE-' + did.replace(/-/g, '');
  const lines = [
    {
      id: p.id,
      clientName: p.clientName,
      supplierName: p.supplierName,
      supplierSku: p.supplierSku,
      quantity: q,
      unit: p.unit,
      unitPriceKopecks: p.unitPriceKopecks,
      lineTotalKopecks: q * p.unitPriceKopecks,
      shippingEta: '5 раб. дн. после оплаты',
      warehouseId: 'remote' as const,
      leadBusinessDays: 5,
    },
  ];
  s.documents = [
    {
      documentId: did,
      number,
      filename: 'invoice-' + number + '.pdf',
      url: '/api/v3/sessions/' + sid + '/invoices/' + did,
      warehouseId: 'remote',
      stage: 'invoiced',
      revision: 2,
      issuedAt: at,
      paidAt: null,
      preparingAt: null,
      shippedAt: null,
      cancelledAt: null,
      plannedDate: null,
      totalKopecks: 500000,
      sha256: 'b'.repeat(64),
      lines,
    },
  ];
  s.revision = 2;
  s.stage = 'invoiced';
  Object.assign(s.view, {
    matched: 1,
    pending: 9,
    totalKopecks: 500000,
    selectedKopecks: 500000,
    reservedKopecks: 500000,
    invoicedKopecks: 500000,
    selectedQuantity: q,
    reservedQuantity: q,
    invoicedQuantity: q,
    invoiceAvailable: true,
    statusLabel: 'Счёт выставлен',
  });
  s.history.push(
    {
      revision: 1,
      stage: 'matching',
      at,
      type: 'selection_changed',
      details: { productId: 10, before, after },
    },
    {
      revision: 2,
      stage: 'invoiced',
      at,
      type: 'invoice_issued',
      details: {
        documentId: did,
        warehouseId: 'remote',
        number,
        totalKopecks: 500000,
        lines,
      },
    },
  );
  s.movements.push(
    {
      id: '00000001-0000-4000-8000-000000000010',
      productId: 10,
      warehouseId: 'remote',
      revision: 1,
      at,
      type: 'reserve',
      quantity: q,
      before: b,
      after: r,
      documentId: null,
    },
    {
      id: '00000002-0000-4000-8000-000000000010',
      productId: 10,
      warehouseId: 'remote',
      revision: 2,
      at,
      type: 'commit',
      quantity: q,
      before: r,
      after: committed,
      documentId: did,
    },
  );
  return s;
}
describe('C6 source terms and buyer clarity', () => {
  it('keeps source identity and exact conditions, synthetic tenth is not source', () => {
    expect(source.items.map((i) => sourceEta(i.id))).toEqual(
      source.items.map((i) => i.shippingEta),
    );
    expect(sourceEta(10)).toBeNull();
    expect(offerEta(10)).toBe('10 рабочих дней после оплаты');
    expect(source.items.map((i) => offerLead(i.id))).toEqual([
      3, 3, 3, 3, 3, 3, 3, 7, 7, 10,
    ]);
  });
  it('accepts C5 and C6 draft summaries, not a forged or pending term', () => {
    expect(snapshotSchema.safeParse(fixture()).success).toBe(true);
    const s = currentTerms(fixture());
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    s.view.items[0].shippingEta = 'Основной склад: 5 рабочих дней после оплаты';
    expect(snapshotSchema.safeParse(s).success).toBe(false);
    const p = fixture();
    p.view.items[9].shippingEta = offerEta(10);
    expect(snapshotSchema.safeParse(p).success).toBe(false);
  });
  it('accepts exact legacy and mixed-source-range new main documents, not mixed policies or forged conditions', () => {
    const legacy = issued(),
      modern = currentTerms(issued());
    expect(snapshotSchema.safeParse(legacy).success).toBe(true);
    expect(snapshotSchema.safeParse(modern).success).toBe(true);
    expect(documentTerms(modern.documents[0])).toEqual([
      '2-3 рабочих дня после оплаты',
      '5-7 рабочих дней после оплаты',
    ]);
    expect(maxDocumentLead(modern.documents[0])).toBe(7);
    const corrupt = (edit: (d: Document) => void) => {
      const s = currentTerms(issued());
      edit(s.documents[0]);
      const e = s.history.at(-1)!;
      if (e.type === 'invoice_issued')
        e.details.lines = structuredClone(s.documents[0].lines);
      return s;
    };
    for (const s of [
      corrupt((d) => {
        d.lines[0].leadBusinessDays = 1;
        d.lines[0].shippingEta = '1 раб. дн. после оплаты';
      }),
      corrupt((d) => {
        d.lines[0].shippingEta = '2-3 рабочих дня до оплаты';
      }),
      corrupt((d) => {
        d.lines[0].leadBusinessDays = 7;
      }),
      corrupt((d) => {
        d.lines[0].shippingEta = offerEta(8);
        d.lines[0].leadBusinessDays = 7;
      }),
    ])
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    const fake = issued();
    fake.documents[0].lines[0].shippingEta = '1 раб. дн. до оплаты';
    expect(snapshotSchema.safeParse(fake).success).toBe(false);
  });
  it('plans old paid date by old persisted terms and new batch by maximum 7', () => {
    const old = pay(issued()),
      modern = pay(currentTerms(issued()));
    expect(old.documents[0].plannedDate).toBe('2026-12-28');
    expect(modern.documents[0].plannedDate).toBe('2027-01-05');
    expect(snapshotSchema.safeParse(old).success).toBe(true);
    expect(snapshotSchema.safeParse(modern).success).toBe(true);
    const huge = pay(currentTerms(issued()));
    huge.documents[0].lines[0].leadBusinessDays = 999999999;
    expect(snapshotSchema.safeParse(huge).success).toBe(false);
    modern.documents[0].plannedDate = plannedDate(at, 3);
    expect(snapshotSchema.safeParse(modern).success).toBe(false);
  });
  it('validates remote tenth legacy and new exact 10, rejects 5-day deadline on new offer', () => {
    const old = pay(tenthIssued()),
      modern = pay(currentTerms(tenthIssued()));
    expect(snapshotSchema.safeParse(old).success).toBe(true);
    expect(snapshotSchema.safeParse(modern).success).toBe(true);
    expect(old.documents[0].plannedDate).toBe('2027-01-01');
    expect(modern.documents[0].plannedDate).toBe('2027-01-08');
    expect(modern.documents[0].lines[0].shippingEta).toBe(
      '10 рабочих дней после оплаты',
    );
    modern.documents[0].plannedDate = plannedDate(at, 5);
    expect(snapshotSchema.safeParse(modern).success).toBe(false);
  });
  it('deduplicates only display terms, retains legacy plus draft terms and warehouse ownership', () => {
    const s = issued(),
      item = s.view.items[0],
      old = s.documents[0],
      modern = currentTerms(issued()).documents[0];
    item.allocations[0].draft = 1;
    expect(allocationTerms(item, 'main', [old, modern])).toEqual([
      offerEta(1),
      '1 раб. дн. после оплаты',
    ]);
    expect(allocationTerms(item, 'remote', [old, modern])).toEqual([]);
    expect(
      allocationTerms(item, 'main', [{ ...old, stage: 'cancelled' }, modern]),
    ).toEqual([offerEta(1)]);
    expect(allocationTerms(s.view.items[9], 'remote', [old])).toEqual([]);
    expect(old.lines[0].shippingEta).toBe('1 раб. дн. после оплаты');
  });
  it('preliminary cost includes a partly matched remainder and does not promise a fixed unissued total', () => {
    const s = fixture();
    expect(costCopy(s)).toEqual({
      label: 'Предварительная стоимость',
      note: 'Итог может измениться после подбора оставшихся товаров.',
    });
    s.view.items[9].excluded = true;
    s.view.items[0].unselectedQuantity = 1;
    expect(costCopy(s).label).toBe('Предварительная стоимость');
    s.view.items[0].unselectedQuantity = 0;
    expect(costCopy(s).label).toBe('Сумма выбранных товаров');
    expect(costCopy(s).note).toContain('может измениться');
  });
  it('prioritizes unpaid invoice in partial/mixed statuses, otherwise explicit no action', () => {
    const s = issued();
    s.view.partial = true;
    s.stage = 'preparing';
    expect(buyerNextStep(s)).toContain(
      'Скачайте учебный счёт. Реальная оплата не требуется.',
    );
    expect(buyerNextStep(s)).toContain('Остальные товары ещё подбираются.');
    expect(buyerNextStep(fixture('received'))).toContain(
      'От вас действий не требуется.',
    );
    expect(buyerNextStep(fixture())).toContain('выставления счёта');
    expect(buyerNextStep(pay(currentTerms(issued())))).toContain(
      'подготовки товаров',
    );
    s.documents[0].stage = 'shipped';
    s.view.complete = true;
    expect(buyerNextStep(s)).toContain('Обработка завершена');
    const steps = orderSteps(issued());
    expect(steps.map((x) => x.state)).toEqual([
      'Пройден',
      'В работе',
      'В работе',
    ]);
  });
});

describe('C6 rendered summaries with validated new-contract fixtures', () => {
  it('renders exact new mixed product terms and maximum seven-day planned deadline', () => {
    const s = pay(currentTerms(issued()));
    const html = renderToStaticMarkup(
      createElement(InvoiceSummary, {
        snapshot: s,
        disabled: false,
        busy: null,
        error: null,
        onDownload: () => {},
      }),
    );
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    const items = renderToStaticMarkup(
      createElement(Positions, {
        items: s.view.items,
        warehouses: s.warehouses,
        documents: s.documents,
      }),
    );
    const status = renderToStaticMarkup(
      createElement(StatusOverview, { snapshot: s }),
    );
    expect(items).toContain('2-3 рабочих дня после оплаты');
    expect(items).toContain('5-7 рабочих дней после оплаты');
    expect(html).toContain('Отгрузка до ');
    expect(html).toContain('05.01.2027');
    expect(status).toContain('Предварительная стоимость');
    expect(status).toContain(
      'Итог может измениться после подбора оставшихся товаров.',
    );
    expect(items).not.toContain('Срок: 1 раб. дн.');
    expect(status).toContain('Этапы обработки заявки');
    expect(html).not.toContain('cabinet-batch-steps');
  });
  it('renders ten-day synthetic invoice deadline and a truthful next action', () => {
    const s = pay(currentTerms(tenthIssued()));
    const html = renderToStaticMarkup(
      createElement(InvoiceSummary, {
        snapshot: s,
        disabled: false,
        busy: null,
        error: null,
        onDownload: () => {},
      }),
    );
    const status = renderToStaticMarkup(
      createElement(StatusOverview, { snapshot: s }),
    );
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    const items = renderToStaticMarkup(
      createElement(Positions, {
        items: s.view.items,
        warehouses: s.warehouses,
        documents: s.documents,
      }),
    );
    expect(items).toContain('10 рабочих дней после оплаты');
    expect(html).toContain('Отгрузка до ');
    expect(html).toContain('08.01.2027');
    expect(status).toContain('Следующий шаг');
    expect(status).toContain('От вас действий не требуется.');
    expect(status).not.toContain('0 полностью исключено');
  });
});

const threeStores: Snapshot['warehouses'] = [
  { id: 'fast', name: 'Основной склад', leadBusinessDays: 3 },
  { id: 'regional', name: 'Региональный склад', leadBusinessDays: 7 },
  { id: 'long', name: 'Удалённый склад', leadBusinessDays: 10 },
];
const groupFor = (id: number): WarehouseId =>
  id <= 7 ? 'fast' : id <= 9 ? 'regional' : 'long';
const balanceOf = (
  a: Snapshot['view']['items'][number]['allocations'][number],
) => ({
  onHand: a.onHand,
  reserved: a.reserved,
  draft: a.draft,
  available: a.available,
});
function threeFixture(
  stage: 'received' | 'matching' = 'matching',
  sessionId = sid,
): Snapshot {
  const s = fixture(stage, sessionId);
  s.warehouses = structuredClone(threeStores);
  for (const i of s.view.items) {
    i.allocations = s.warehouses.map((w) => {
      const assigned = w.id === groupFor(i.id),
        q = assigned ? i.selectedQuantity : 0,
        seed = assigned ? seeds[i.id - 1][0] + seeds[i.id - 1][1] : 0;
      return {
        warehouseId: w.id,
        onHand: seed,
        reserved: q,
        draft: q,
        available: seed - q,
        committed: 0,
        shipped: 0,
      };
    });
  }
  for (const m of s.movements) {
    m.warehouseId = groupFor(m.productId);
    const a = s.view.items[m.productId - 1].allocations.find(
      (a) => a.warehouseId === m.warehouseId,
    )!;
    m.before = { onHand: a.onHand, reserved: 0, draft: 0, available: a.onHand };
    m.after = balanceOf(a);
  }
  return currentTerms(s);
}
function recount(s: Snapshot) {
  const v = s.view,
    fields = ['selected', 'reserved', 'invoiced', 'paid', 'shipped'] as const;
  for (const k of fields) {
    v[`${k}Quantity`] = v.items.reduce((n, i) => n + i[`${k}Quantity`], 0);
    v[`${k}Kopecks`] = v.items.reduce(
      (n, i) => n + i[`${k}Quantity`] * (i.unitPriceKopecks ?? 0),
      0,
    );
  }
  v.matched = v.items.filter((i) => i.status === 'matched').length;
  v.pending = v.items.filter((i) => i.status === 'pending').length;
  v.excluded = v.items.filter((i) => i.status === 'excluded').length;
  v.totalKopecks = v.matched ? v.selectedKopecks : null;
  v.fulfilledPositions = v.items.filter(
    (i) => i.remainingQuantity === 0,
  ).length;
  v.complete =
    v.items.every((i) => i.remainingQuantity === 0 || i.excluded) &&
    v.selectedQuantity === v.shippedQuantity;
  v.partial = v.shippedQuantity > 0 && !v.complete;
  v.invoiceAvailable = s.documents.some((d) => d.stage !== 'cancelled');
  if (v.complete) {
    s.stage = 'shipped';
    v.statusLabel = 'Товары отгружены';
  } else if (v.partial) {
    s.stage = 'preparing';
    v.statusLabel = 'Частично отгружено: ' + v.fulfilledPositions + ' из 10';
  } else {
    s.stage =
      (['invoiced', 'paid', 'preparing'] as const).find((st) =>
        s.documents.some((d) => documentParts(d).some((p) => p.stage === st)),
      ) ?? 'matching';
    v.statusLabel = {
      matching: 'Подбираем товары',
      invoiced: 'Счёт выставлен',
      paid: 'Оплата получена',
      preparing: 'Готовим к отгрузке',
    }[s.stage];
  }
  for (const i of v.items)
    i.shippingEta =
      s.warehouses
        .flatMap((w) => {
          const terms = allocationTerms(i, w.id, s.documents);
          return terms.length ? [w.name + ': ' + terms.join(', ')] : [];
        })
        .join('; ') || null;
}
let moveSequence = 100;
function addMove(
  s: Snapshot,
  i: Snapshot['view']['items'][number],
  a: Snapshot['view']['items'][number]['allocations'][number],
  type: Snapshot['movements'][number]['type'],
  quantity: number,
  before: Snapshot['movements'][number]['before'],
  documentId: string | null = null,
) {
  s.movements.push({
    id: '00000000-0000-4000-8000-' + String(++moveSequence).padStart(12, '0'),
    productId: i.id,
    warehouseId: a.warehouseId,
    revision: s.revision,
    at,
    type,
    quantity,
    before,
    after: balanceOf(a),
    documentId,
  });
}
function reserveLong(s: Snapshot) {
  const i = s.view.items[9],
    p = s.catalogue[9],
    a = i.allocations[2],
    q = 4;
  const before = {
    targetQuantity: i.targetQuantity,
    excluded: false,
    allocations: i.allocations.map((x) => ({
      warehouseId: x.warehouseId,
      quantity: x.draft,
    })),
  };
  s.revision++;
  const old = balanceOf(a);
  Object.assign(a, { draft: q, reserved: q, available: a.onHand - q });
  Object.assign(i, {
    status: 'matched',
    selectedQuantity: q,
    reservedQuantity: q,
    unselectedQuantity: 0,
    quantity: q,
    supplierName: p.supplierName,
    supplierSku: p.supplierSku,
    unitPriceKopecks: p.unitPriceKopecks,
    lineTotalKopecks: q * p.unitPriceKopecks,
  });
  addMove(s, i, a, 'reserve', q, old);
  recount(s);
  const after = {
    ...before,
    allocations: i.allocations.map((x) => ({
      warehouseId: x.warehouseId,
      quantity: x.draft,
    })),
  };
  s.history.push({
    revision: s.revision,
    stage: s.stage,
    at,
    type: 'selection_changed',
    details: { productId: 10, before, after },
  });
}
function issueGroup(
  s: Snapshot,
  w: WarehouseId,
): import('./types').LegacyDocument {
  s.revision++;
  const documentId =
      '00000000-0000-4000-9000-' + String(s.revision).padStart(12, '0'),
    number =
      'DEMO-853933-' + w.toUpperCase() + '-' + documentId.replace(/-/g, '');
  const lines: Document['lines'] = [];
  for (const i of s.view.items) {
    const a = i.allocations.find((x) => x.warehouseId === w)!;
    if (!a.draft) continue;
    const q = a.draft,
      p = s.catalogue[i.id - 1],
      before = balanceOf(a);
    lines.push({
      id: i.id,
      clientName: p.clientName,
      supplierName: p.supplierName,
      supplierSku: p.supplierSku,
      quantity: q,
      unit: p.unit,
      unitPriceKopecks: p.unitPriceKopecks,
      lineTotalKopecks: p.unitPriceKopecks * q,
      shippingEta: offerEta(i.id),
      leadBusinessDays: offerLead(i.id),
      warehouseId: w,
    });
    a.committed += q;
    a.draft = 0;
    i.invoicedQuantity += q;
    addMove(s, i, a, 'commit', q, before, documentId);
  }
  const d: import('./types').LegacyDocument = {
    documentId,
    number,
    filename: 'invoice-' + number + '.pdf',
    url: '/api/v3/sessions/' + s.sessionId + '/invoices/' + documentId,
    warehouseId: w,
    stage: 'invoiced',
    revision: s.revision,
    issuedAt: at,
    paidAt: null,
    preparingAt: null,
    shippedAt: null,
    cancelledAt: null,
    plannedDate: null,
    totalKopecks: lines.reduce((n, l) => n + l.lineTotalKopecks, 0),
    sha256: 'c'.repeat(64),
    lines,
  };
  s.documents.push(d);
  recount(s);
  s.history.push({
    revision: s.revision,
    stage: s.stage,
    at,
    type: 'invoice_issued',
    details: {
      documentId,
      warehouseId: w,
      number,
      totalKopecks: d.totalKopecks,
      lines: structuredClone(lines),
    },
  });
  return d;
}
function advanceGroup(
  s: Snapshot,
  d: import('./types').LegacyDocument,
  to: 'paid' | 'preparing' | 'shipped',
) {
  const from = d.stage;
  s.revision++;
  d.stage = to;
  if (to === 'paid') {
    d.paidAt = at;
    d.plannedDate = plannedDate(at, maxDocumentLead(d));
  } else if (to === 'preparing') d.preparingAt = at;
  else d.shippedAt = at;
  for (const l of d.lines) {
    const i = s.view.items[l.id - 1],
      a = i.allocations.find((a) => a.warehouseId === d.warehouseId)!;
    if (to === 'paid') i.paidQuantity += l.quantity;
    if (to === 'shipped') {
      const before = balanceOf(a);
      a.onHand -= l.quantity;
      a.reserved -= l.quantity;
      a.committed -= l.quantity;
      a.shipped += l.quantity;
      i.shippedQuantity += l.quantity;
      i.remainingQuantity -= l.quantity;
      i.reservedQuantity -= l.quantity;
      addMove(s, i, a, 'ship', l.quantity, before, d.documentId);
    }
  }
  recount(s);
  const type = {
    paid: 'payment_recorded',
    preparing: 'preparation_started',
    shipped: 'shipment_recorded',
  } as const;
  s.history.push({
    revision: s.revision,
    stage: s.stage,
    at,
    type: type[to],
    details: {
      documentId: d.documentId,
      warehouseId: d.warehouseId,
      from,
      to,
      totalKopecks: d.totalKopecks,
    },
  });
}
describe('C7 exact profile contract', () => {
  it('validates both old and new fresh profiles and every seed including zero unassigned stock', () => {
    expect(snapshotSchema.safeParse(fixture()).success).toBe(true);
    const s = threeFixture();
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(snapshotSchema.safeParse(threeFixture('received')).success).toBe(
      true,
    );
    expect(
      s.view.items.map((i) => i.allocations.reduce((n, a) => n + a.onHand, 0)),
    ).toEqual([85, 200, 150, 120, 65, 160, 120, 60, 25, 30]);
    expect(
      s.warehouses.map((w) =>
        s.view.items.reduce(
          (n, i) =>
            n + (i.allocations.find((a) => a.warehouseId === w.id)?.draft ?? 0),
          0,
        ),
      ),
    ).toEqual([90, 12, 0]);
  });
  it('rejects mixed, reversed, duplicate, misnamed or wrong-lead warehouse profiles and allocations', () => {
    const edits: Array<(s: Snapshot) => void> = [
      (s) => {
        s.warehouses[0].id = 'main';
      },
      (s) => {
        s.warehouses.reverse();
      },
      (s) => {
        s.warehouses[1] = s.warehouses[0];
      },
      (s) => {
        s.warehouses[1].name = 'Удалённый склад';
      },
      (s) => {
        s.warehouses[0].leadBusinessDays = 1;
      },
      (s) => {
        s.view.items[0].allocations.pop();
      },
      (s) => {
        s.view.items[0].allocations.reverse();
      },
      (s) => {
        s.view.items[0].allocations[1].warehouseId = 'remote';
      },
      (s) => {
        s.view.items[0].allocations[1].onHand = 1;
        s.view.items[0].allocations[1].available = 1;
      },
      (s) => {
        s.view.items[0].allocations[0].onHand++;
        s.view.items[0].allocations[0].available++;
      },
      (s) => {
        s.view.items[0].shippingEta = 'Основной склад: 3 раб. дн. после оплаты';
      },
    ];
    for (const edit of edits) {
      const s = threeFixture();
      edit(s);
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    }
  });
  it('keeps independent fast/regional/long amounts, planned dates and truthful partial states', () => {
    const s = threeFixture();
    const fast = issueGroup(s, 'fast'),
      regional = issueGroup(s, 'regional');
    reserveLong(s);
    const long = issueGroup(s, 'long');
    expect(s.documents.map((d) => d.totalKopecks)).toEqual([
      6584400, 6594200, 500000,
    ]);
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(buyerNextStep(s)).toContain('Скачайте учебные счета.');
    expect(costCopy(s).note).toContain('зафиксированы');
    for (const [d, n, date] of [
      [fast, 7, '2026-12-30'],
      [regional, 9, '2027-01-05'],
      [long, 10, '2027-01-08'],
    ] as const) {
      advanceGroup(s, d, 'paid');
      expect(d.plannedDate).toBe(date);
      expect(snapshotSchema.safeParse(s).success).toBe(true);
      advanceGroup(s, d, 'preparing');
      expect(snapshotSchema.safeParse(s).success).toBe(true);
      advanceGroup(s, d, 'shipped');
      expect(snapshotSchema.safeParse(s).success).toBe(true);
      expect(s.view.fulfilledPositions).toBe(n);
      if (n < 10) {
        expect(s.view.partial).toBe(true);
        expect(buyerNextStep(s)).toContain('Скачайте учебн');
      }
    }
    expect(s.view).toMatchObject({
      complete: true,
      partial: false,
      shippedQuantity: 106,
      shippedKopecks: 13678600,
      reservedQuantity: 0,
    });
    expect(buyerNextStep(s)).toContain('Обработка завершена');
  });
  it('rejects new profile legacy or wrong-store invoices, forged history and ledger', () => {
    const base = threeFixture();
    const d = issueGroup(base, 'fast');
    reserveLong(base);
    issueGroup(base, 'long');
    const mutate = (edit: (s: Snapshot) => void) => {
      const s = structuredClone(base);
      edit(s);
      expect(snapshotSchema.safeParse(s).success).toBe(false);
    };
    mutate((s) => {
      for (const l of s.documents[0].lines) {
        l.leadBusinessDays = 5;
        l.shippingEta = '5 раб. дн. после оплаты';
      }
      const e = s.history.find((x) => x.type === 'invoice_issued')!;
      if (e.type === 'invoice_issued')
        e.details.lines = structuredClone(s.documents[0].lines);
    });
    mutate((s) => {
      s.documents[0].warehouseId = 'remote';
    });
    mutate((s) => {
      s.documents[0].lines[0].warehouseId = 'regional';
    });
    mutate((s) => {
      const e = s.history.find((x) => x.type === 'selection_changed')!;
      if (e.type === 'selection_changed')
        e.details.after.allocations[2].quantity = 3;
    });
    mutate((s) => {
      const e = s.history.find((x) => x.type === 'selection_changed')!;
      if (e.type === 'selection_changed')
        e.details.before.allocations.reverse();
    });
    mutate((s) => {
      const e = s.history.find((x) => x.type === 'selection_changed')!;
      if (e.type === 'selection_changed')
        e.details.after.allocations[0].quantity = 1;
    });
    mutate((s) => {
      s.movements[0].warehouseId = 'remote';
    });
    mutate((s) => {
      s.movements.find((m) => m.documentId === d.documentId)!.documentId = null;
    });
    mutate((s) => {
      s.movements.find((m) => m.documentId === d.documentId)!.documentId =
        s.documents[1].documentId;
    });
    mutate((s) => {
      s.movements[0].revision = 1;
    });
  });
  it('accepts new-profile create and old-to-new reset envelope without changing existing ID', async () => {
    const result = {
      sessionId: sid,
      readerToken: 'reader',
      employeeToken: 'employee',
      expiresAt,
      snapshot: threeFixture(),
    };
    respond(result, 201);
    expect(
      (await createSession('matching')).snapshot.warehouses.map((w) => w.id),
    ).toEqual(['fast', 'regional', 'long']);
    respond(
      {
        ...result,
        sessionId: other,
        snapshot: threeFixture('received', other),
      },
      201,
    );
    expect(
      (await resetSession(sid, 'employee', 7)).snapshot.warehouses,
    ).toHaveLength(3);
    respond({ ...result, snapshot: threeFixture('received') }, 201);
    await expect(resetSession(sid, 'employee', 7)).rejects.toMatchObject({
      status: 502,
    });
  });
  it('renders all three groups and unknown long cost without showing a zero as the offer', () => {
    const s = threeFixture();
    const html = renderToStaticMarkup(
      createElement(InvoiceSummary, {
        snapshot: s,
        disabled: false,
        busy: null,
        error: null,
        onDownload: () => {},
      }),
    );
    expect(html).toContain('data-warehouse-summary="fast"');
    expect(html).toContain('data-warehouse-summary="regional"');
    expect(html).toContain('data-warehouse-summary="long"');
    expect(html).not.toContain('65 844');
    expect(html).not.toContain('65 942');
    const status = renderToStaticMarkup(
      createElement(StatusOverview, { snapshot: s }),
    );
    expect(status).toContain('131 786');
    expect(status).toContain('Предварительная стоимость');
    const long = html.slice(html.indexOf('data-warehouse-summary="long"'));
    expect(long).toContain('Ожидает подбора');
    expect(long).toContain('стоимость уточняется');
    expect(long).toContain('10 рабочих дней после оплаты (учебный срок)');
  });
});

function selectedFixture(
  keys?: InvoiceSelectionItem[],
  legacy = false,
): { s: Snapshot; d: SelectedDocument } {
  const s = legacy ? currentTerms(fixture()) : threeFixture();
  s.invoiceSelectionAvailable = true;
  if (!legacy) reserveLong(s);
  // Test legacy split of the same product on two stores, with a real draft history.
  if (legacy) {
    const i = s.view.items[0],
      a = i.allocations[0],
      b = i.allocations[1];
    const before = {
      targetQuantity: i.targetQuantity,
      excluded: false,
      allocations: i.allocations.map((x) => ({
        warehouseId: x.warehouseId,
        quantity: x.draft,
      })),
    };
    s.revision++;
    let old = balanceOf(a);
    a.draft -= 3;
    a.reserved -= 3;
    a.available += 3;
    addMove(s, i, a, 'release', 3, old);
    old = balanceOf(b);
    b.draft += 3;
    b.reserved += 3;
    b.available -= 3;
    addMove(s, i, b, 'reserve', 3, old);
    recount(s);
    s.history.push({
      revision: s.revision,
      stage: s.stage,
      at,
      type: 'selection_changed',
      details: {
        productId: 1,
        before,
        after: {
          ...before,
          allocations: i.allocations.map((x) => ({
            warehouseId: x.warehouseId,
            quantity: x.draft,
          })),
        },
      },
    });
  }
  return {
    s,
    d: issueSelectedFixture(
      s,
      keys ??
        s.view.items.flatMap((i) =>
          i.allocations
            .filter((a) => a.draft > 0)
            .map((a) => ({ productId: i.id, warehouseId: a.warehouseId })),
        ),
    ),
  };
}
function issueSelectedFixture(
  s: Snapshot,
  keys: InvoiceSelectionItem[],
): SelectedDocument {
  const wanted = new Set(keys.map((k) => k.productId + ':' + k.warehouseId));
  s.revision++;
  const documentId =
      '00000000-0000-4000-9100-' + String(s.revision).padStart(12, '0'),
    number = 'DEMO-853933-SELECTED-' + documentId.replace(/-/g, '');
  const lines: Document['lines'] = [],
    parts: FulfillmentPart[] = [];
  for (const w of s.warehouses) {
    let total = 0;
    for (const i of s.view.items) {
      if (!wanted.has(i.id + ':' + w.id)) continue;
      const a = i.allocations.find((a) => a.warehouseId === w.id)!,
        p = s.catalogue[i.id - 1],
        q = a.draft,
        before = balanceOf(a);
      const l = {
        id: i.id,
        clientName: p.clientName,
        supplierName: p.supplierName,
        supplierSku: p.supplierSku,
        quantity: q,
        unit: p.unit,
        unitPriceKopecks: p.unitPriceKopecks,
        lineTotalKopecks: q * p.unitPriceKopecks,
        shippingEta: offerEta(i.id),
        leadBusinessDays: offerLead(i.id),
        warehouseId: w.id,
      };
      lines.push(l);
      total += l.lineTotalKopecks;
      a.committed += q;
      a.draft = 0;
      i.invoicedQuantity += q;
      addMove(s, i, a, 'commit', q, before, documentId);
    }
    if (total > 0)
      parts.push({
        warehouseId: w.id,
        stage: 'invoiced',
        paidAt: null,
        preparingAt: null,
        shippedAt: null,
        cancelledAt: null,
        plannedDate: null,
        totalKopecks: total,
      });
  }
  const d: SelectedDocument = {
    documentId,
    number,
    filename: 'invoice-' + number + '.pdf',
    url: '/api/v3/sessions/' + s.sessionId + '/invoices/' + documentId,
    warehouseId: null,
    stage: 'invoiced',
    revision: s.revision,
    issuedAt: at,
    paidAt: null,
    preparingAt: null,
    shippedAt: null,
    cancelledAt: null,
    plannedDate: null,
    totalKopecks: lines.reduce((n, l) => n + l.lineTotalKopecks, 0),
    sha256: 'd'.repeat(64),
    lines,
    parts,
  };
  s.documents.push(d);
  recount(s);
  s.history.push({
    revision: s.revision,
    stage: s.stage,
    at,
    type: 'selected_invoice_issued',
    details: {
      documentId,
      number,
      totalKopecks: d.totalKopecks,
      lines: structuredClone(lines),
      warehouseIds: parts.map((p) => p.warehouseId),
    },
  });
  return d;
}
function selectedActionFixture(
  s: Snapshot,
  d: SelectedDocument,
  action: 'pay' | 'prepare' | 'ship' | 'cancel',
  warehouseId?: WarehouseId,
) {
  s.revision++;
  if (action === 'pay' || action === 'cancel') {
    for (const p of d.parts) {
      p.stage = action === 'pay' ? 'paid' : 'cancelled';
      if (action === 'pay') {
        p.paidAt = at;
        p.plannedDate = plannedDate(
          at,
          Math.max(
            ...d.lines
              .filter((l) => l.warehouseId === p.warehouseId)
              .map((l) => l.leadBusinessDays),
          ),
        );
      } else p.cancelledAt = at;
    }
    for (const l of d.lines) {
      const i = s.view.items[l.id - 1],
        a = i.allocations.find((a) => a.warehouseId === l.warehouseId)!;
      if (action === 'pay') i.paidQuantity += l.quantity;
      else {
        const before = balanceOf(a);
        a.reserved -= l.quantity;
        a.committed -= l.quantity;
        a.available += l.quantity;
        i.selectedQuantity -= l.quantity;
        i.invoicedQuantity -= l.quantity;
        i.reservedQuantity -= l.quantity;
        i.unselectedQuantity += l.quantity;
        i.quantity = i.selectedQuantity || i.targetQuantity;
        i.lineTotalKopecks = i.selectedQuantity
          ? i.selectedQuantity * l.unitPriceKopecks
          : null;
        if (!i.selectedQuantity)
          Object.assign(i, {
            status: 'pending',
            supplierName: null,
            supplierSku: null,
            unitPriceKopecks: null,
          });
        addMove(s, i, a, 'release', l.quantity, before, d.documentId);
      }
    }
    if (action === 'pay') {
      d.stage = 'paid';
      d.paidAt = at;
      d.plannedDate = d.parts
        .map((p) => p.plannedDate!)
        .sort()
        .at(-1)!;
    } else {
      d.stage = 'cancelled';
      d.cancelledAt = at;
      d.url = '';
    }
    recount(s);
    s.history.push({
      revision: s.revision,
      stage: s.stage,
      at,
      type:
        action === 'pay'
          ? 'selected_payment_recorded'
          : 'selected_invoice_cancelled',
      details: {
        documentId: d.documentId,
        warehouseIds: d.parts.map((p) => p.warehouseId),
        totalKopecks: d.totalKopecks,
      },
    });
  } else {
    const p = d.parts.find((p) => p.warehouseId === warehouseId)!,
      from = p.stage;
    p.stage = action === 'prepare' ? 'preparing' : 'shipped';
    if (action === 'prepare') {
      p.preparingAt = at;
      d.preparingAt = at;
    } else {
      p.shippedAt = at;
      for (const l of d.lines.filter((l) => l.warehouseId === warehouseId)) {
        const i = s.view.items[l.id - 1],
          a = i.allocations.find((a) => a.warehouseId === warehouseId)!,
          before = balanceOf(a);
        a.onHand -= l.quantity;
        a.reserved -= l.quantity;
        a.committed -= l.quantity;
        a.shipped += l.quantity;
        i.shippedQuantity += l.quantity;
        i.remainingQuantity -= l.quantity;
        i.reservedQuantity -= l.quantity;
        addMove(s, i, a, 'ship', l.quantity, before, d.documentId);
      }
    }
    d.stage = d.parts.every((p) => p.stage === 'shipped')
      ? 'shipped'
      : d.parts.some((p) => p.stage === 'shipped')
        ? 'partially_shipped'
        : 'preparing';
    if (d.stage === 'shipped') d.shippedAt = at;
    recount(s);
    s.history.push({
      revision: s.revision,
      stage: s.stage,
      at,
      type:
        action === 'prepare'
          ? 'selected_preparation_started'
          : 'selected_shipment_recorded',
      details: {
        documentId: d.documentId,
        warehouseId: p.warehouseId,
        from,
        to: p.stage,
        totalKopecks: p.totalKopecks,
      },
    });
  }
}
describe('C8 selected invoice contract', () => {
  it('one header, one payment, independent shipment, exact dates and totals', () => {
    const { s, d } = selectedFixture();
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(d.totalKopecks).toBe(13678600);
    expect(d.parts.map((p) => p.totalKopecks)).toEqual([
      6584400, 6594200, 500000,
    ]);
    expect(s.documents).toHaveLength(1);
    selectedActionFixture(s, d, 'pay');
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(s.view.paidKopecks).toBe(13678600);
    expect(d.parts.map((p) => p.plannedDate)).toEqual([
      '2026-12-30',
      '2027-01-05',
      '2027-01-08',
    ]);
    expect(d.plannedDate).toBe('2027-01-08');
    for (const [w, n] of [
      ['long', 1],
      ['fast', 8],
      ['regional', 10],
    ] as const) {
      selectedActionFixture(s, d, 'prepare', w);
      expect(snapshotSchema.safeParse(s).success).toBe(true);
      selectedActionFixture(s, d, 'ship', w);
      expect(snapshotSchema.safeParse(s).success).toBe(true);
      expect(s.view.fulfilledPositions).toBe(n);
      expect(d.stage).toBe(n === 10 ? 'shipped' : 'partially_shipped');
      expect(s.view.paidKopecks).toBe(13678600);
    }
    expect(s.view).toMatchObject({
      complete: true,
      partial: false,
      reservedQuantity: 0,
      shippedQuantity: 106,
      shippedKopecks: 13678600,
    });
  });
  it('arbitrary subset and cancellation preserve unrelated draft and old invoice', () => {
    const { s, d } = selectedFixture([
      { productId: 1, warehouseId: 'fast' },
      { productId: 8, warehouseId: 'regional' },
    ]);
    const old = issueGroup(s, 'long');
    expect(d.lines.map((l) => l.id)).toEqual([1, 8]);
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    const remaining = s.view.items[1].allocations[0].draft;
    expect(remaining).toBeGreaterThan(0);
    expect(warehouseOccupied(s.documents, 'fast')).toBe(true);
    selectedActionFixture(s, d, 'cancel');
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(s.view.items[1].allocations[0].draft).toBe(remaining);
    expect(s.documents.find((x) => x.documentId === old.documentId)).toEqual(
      old,
    );
    expect(warehouseOccupied(s.documents, 'fast')).toBe(false);
    expect(s.view.invoicedKopecks).toBe(500000);
  });
  it('legacy split may include identical product id on different warehouses, one unique pair each', () => {
    const { s, d } = selectedFixture(undefined, true);
    expect(
      d.lines.filter((l) => l.id === 1).map((l) => [l.warehouseId, l.quantity]),
    ).toEqual([
      ['main', 5],
      ['remote', 3],
    ]);
    expect(d.totalKopecks).toBe(13178600);
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    selectedActionFixture(s, d, 'pay');
    expect(snapshotSchema.safeParse(s).success).toBe(true);
    expect(d.parts.map((p) => p.plannedDate)).toEqual([
      '2027-01-05',
      '2026-12-30',
    ]);
  });
  it('rejects missing capability, malformed parts, duplicated lines, wrong date/state/amount/events and movement linkage', () => {
    const { s, d } = selectedFixture();
    selectedActionFixture(s, d, 'pay');
    selectedActionFixture(s, d, 'prepare', 'fast');
    selectedActionFixture(s, d, 'ship', 'fast');
    const edit = (fn: (x: Snapshot, y: SelectedDocument) => void) => {
      const x = structuredClone(s),
        y = x.documents[0] as SelectedDocument;
      fn(x, y);
      expect(snapshotSchema.safeParse(x).success).toBe(false);
    };
    edit((x) => {
      delete x.invoiceSelectionAvailable;
    });
    edit((_x, y) => {
      y.parts.pop();
    });
    edit((_x, y) => {
      y.parts.reverse();
    });
    edit((_x, y) => {
      y.parts[0].totalKopecks++;
    });
    edit((_x, y) => {
      y.parts[0].paidAt = null;
    });
    edit((_x, y) => {
      y.parts[0].plannedDate = '2027-01-08';
    });
    edit((_x, y) => {
      y.stage = 'shipped';
    });
    edit((_x, y) => {
      y.shippedAt = at;
    });
    edit((_x, y) => {
      y.lines[0].shippingEta = '1 раб. дн. после оплаты';
    });
    edit((_x, y) => {
      y.lines.push(y.lines[0]);
    });
    edit((x) => {
      x.view.paidKopecks *= 2;
    });
    edit((x) => {
      const e = x.history.find((e) => e.type === 'selected_payment_recorded')!;
      if (e.type === 'selected_payment_recorded')
        e.details.warehouseIds.reverse();
    });
    edit((x) => {
      const e = x.history.find((e) => e.type === 'selected_shipment_recorded')!;
      if (e.type === 'selected_shipment_recorded')
        e.details.warehouseId = 'regional';
    });
    edit((x) => {
      x.movements.find((m) => m.type === 'ship')!.documentId = null;
    });
  });
  it('one actual consumer endpoint selection, one whole payment, part action adds warehouse only', async () => {
    const { s, d } = selectedFixture();
    const keys = d.lines.map((l) => ({
      productId: l.id,
      warehouseId: l.warehouseId,
    }));
    const f = respond(s);
    await issueSelectedInvoice(sid, 'employee', keys, s.revision - 1);
    expect(f.mock.calls[0][0]).toBe(
      '/api/v3/sessions/' + sid + '/invoices/selection',
    );
    expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({
      expectedRevision: s.revision - 1,
      items: keys,
    });
    selectedActionFixture(s, d, 'pay');
    const g = respond(s);
    await batchAction(
      sid,
      'employee',
      d.documentId,
      'pay',
      s.revision - 1,
      true,
    );
    expect(JSON.parse(g.mock.calls[0][1].body)).toEqual({
      expectedRevision: s.revision - 1,
      action: 'pay',
      confirmed: true,
    });
    selectedActionFixture(s, d, 'prepare', 'fast');
    const h = respond(s);
    await batchAction(
      sid,
      'employee',
      d.documentId,
      'prepare',
      s.revision - 1,
      false,
      undefined,
      'fast',
    );
    expect(JSON.parse(h.mock.calls[0][1].body)).toEqual({
      expectedRevision: s.revision - 1,
      action: 'prepare',
      confirmed: false,
      warehouseId: 'fast',
    });
  });
  it('renders one download and three independent parts, one payment and quick jump', () => {
    const { s, d } = selectedFixture();
    const html = renderToStaticMarkup(
      createElement(InvoiceSummary, {
        snapshot: s,
        disabled: false,
        busy: null,
        error: null,
        onDownload: () => {},
      }),
    );
    const status = renderToStaticMarkup(
      createElement(StatusOverview, { snapshot: s }),
    );
    expect((html.match(/class="cabinet-download"/g) || []).length).toBe(1);
    expect((html.match(/data-shipment-document=/g) || []).length).toBe(3);
    expect((html.match(/data-document-id=/g) || []).length).toBe(1);
    expect(html).toContain('Ожидает отметки оплаты');
    expect(status).toContain('#invoice-' + d.documentId);
    expect(status).toContain(d.number);
    selectedActionFixture(s, d, 'pay');
    selectedActionFixture(s, d, 'prepare', 'fast');
    selectedActionFixture(s, d, 'ship', 'fast');
    const partial = renderToStaticMarkup(
      createElement(InvoiceSummary, {
        snapshot: s,
        disabled: false,
        busy: null,
        error: null,
        onDownload: () => {},
      }),
    );
    expect(partial).toContain('Товары отгружены');
    expect(partial).toContain('Оплачен');
    expect(partial).toContain('Отгружено:');
    expect(partial).toContain('08.01.2027');
    expect(buyerNextStep(s)).toContain('Ожидайте подготовки');
  });
});
