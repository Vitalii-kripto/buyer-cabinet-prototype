import { z } from 'zod';
import { snapshotSchema, demoSessionSchema } from './types';
import type {
  Snapshot,
  DemoSession,
  SelectionInput,
  WarehouseId,
  BatchAction,
  Document,
  InvoiceSelectionItem,
} from './types';
export type {
  Snapshot,
  Item,
  Product,
  Warehouse,
  StockView,
  Document,
  Movement,
  LegacyDocument,
  SelectedDocument,
  FulfillmentPart,
  InvoiceSelectionItem,
  HistoryEntry,
  Stage,
  WarehouseId,
  BatchAction,
  SelectionInput,
  DemoSession,
} from './types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super('API request failed');
    this.name = 'ApiError';
  }
}
const prefix = '/api/v3';
async function request<T>(
  path: string,
  consume: (r: Response) => Promise<T>,
  options: RequestInit = {},
  signal?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 15000);
  try {
    const r = await fetch(prefix + path, {
      ...options,
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
    });
    if (!r.ok) {
      let code = 'HTTP_ERROR';
      try {
        const body: unknown = await r.json();
        const parsed = z
          .object({ detail: z.object({ code: z.string() }) })
          .safeParse(body);
        if (parsed.success) code = parsed.data.detail.code;
      } catch {
        /* keep HTTP status */
      }
      throw new ApiError(r.status, code);
    }
    const result = await consume(r);
    if (controller.signal.aborted) throw new ApiError(0, 'ABORTED');
    return result;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(
      0,
      controller.signal.aborted ? 'ABORTED' : 'NETWORK_ERROR',
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
function json<T>(schema: z.ZodType<T>) {
  return async (r: Response) => {
    try {
      return schema.parse(await r.json());
    } catch {
      throw new ApiError(502, 'INVALID_RESPONSE');
    }
  };
}
function auth(token: string) {
  return { Authorization: 'Bearer ' + token };
}
function post(body: unknown, token?: string): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? auth(token) : {}),
    },
    body: JSON.stringify(body),
  };
}
function sessionPath(id: string) {
  return '/sessions/' + encodeURIComponent(id);
}
function verify(condition: unknown): asserts condition {
  if (!condition) throw new ApiError(502, 'INVALID_RESPONSE');
}
export async function createSession(
  initialStage: 'received' | 'matching',
  signal?: AbortSignal,
): Promise<DemoSession> {
  const s = await request(
    '/sessions',
    json(demoSessionSchema),
    post({ initialStage }),
    signal,
  );
  verify(s.snapshot.stage === initialStage);
  return s;
}
export async function getSession(
  sessionId: string,
  token: string,
  signal?: AbortSignal,
): Promise<Snapshot> {
  const s = await request(
    sessionPath(sessionId),
    json(snapshotSchema),
    { headers: auth(token) },
    signal,
  );
  verify(s.sessionId === sessionId);
  return s;
}
async function mutate(
  id: string,
  revision: number,
  path: string,
  options: RequestInit,
  signal?: AbortSignal,
  noOp = false,
): Promise<Snapshot> {
  const s = await request(
    sessionPath(id) + path,
    json(snapshotSchema),
    options,
    signal,
  );
  verify(
    s.sessionId === id &&
      (s.revision === revision + 1 || (noOp && s.revision === revision)),
  );
  return s;
}
export function startSelection(
  id: string,
  token: string,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/start',
    post({ expectedRevision }, token),
    signal,
  );
}
export function selectProduct(
  id: string,
  token: string,
  productId: number,
  input: SelectionInput,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/items/' + encodeURIComponent(productId) + '/selection',
    { ...post({ ...input, expectedRevision }, token), method: 'PUT' },
    signal,
    true,
  );
}
export function issueInvoice(
  id: string,
  token: string,
  warehouseId: WarehouseId,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/invoices',
    post({ expectedRevision, warehouseId }, token),
    signal,
  );
}
export function issueSelectedInvoice(
  id: string,
  token: string,
  items: InvoiceSelectionItem[],
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/invoices/selection',
    post({ expectedRevision, items }, token),
    signal,
  );
}
export function batchAction(
  id: string,
  token: string,
  documentId: string,
  action: BatchAction,
  expectedRevision: number,
  confirmed: boolean,
  signal?: AbortSignal,
  warehouseId?: WarehouseId,
) {
  return mutate(
    id,
    expectedRevision,
    '/invoices/' + encodeURIComponent(documentId) + '/action',
    post(
      {
        expectedRevision,
        action,
        confirmed,
        ...(warehouseId === undefined ? {} : { warehouseId }),
      },
      token,
    ),
    signal,
  );
}
export async function resetSession(
  id: string,
  token: string,
  expectedRevision: number,
) {
  const s = await request(
    sessionPath(id) + '/reset',
    json(demoSessionSchema),
    post({ expectedRevision, confirmed: true }, token),
  );
  verify(
    s.sessionId !== id &&
      s.snapshot.stage === 'received' &&
      s.snapshot.view.reservedQuantity === 0,
  );
  return s;
}
export async function downloadInvoice(
  snapshot: Snapshot,
  invoice: Document,
  token: string,
  signal?: AbortSignal,
  isCurrent?: () => boolean,
): Promise<void> {
  if (
    snapshot.endedAt ||
    invoice.stage === 'cancelled' ||
    !snapshot.documents.some(
      (d) =>
        d.documentId === invoice.documentId &&
        d.sha256 === invoice.sha256 &&
        d.stage !== 'cancelled',
    )
  )
    throw new ApiError(409, 'INVOICE_UNAVAILABLE');
  if (!token) throw new ApiError(401, 'MISSING_CAPABILITY');
  if (!/^invoice-[A-Za-z0-9-]+\.pdf$/.test(invoice.filename))
    throw new ApiError(502, 'INVALID_PDF');
  const path =
    sessionPath(snapshot.sessionId) +
    '/invoices/' +
    encodeURIComponent(invoice.documentId) +
    '?transport=json';
  const blob = await request(
    path,
    async (r) => {
      if (
        !/^application\/json(?:;|$)/i.test(r.headers.get('content-type') ?? '')
      )
        throw new ApiError(502, 'INVALID_PDF');
      let bytes: ArrayBuffer;
      try {
        const payload = z
          .object({
            documentId: z.string(),
            filename: z.string(),
            sha256: z.string(),
            contentBase64: z
              .string()
              .min(1)
              .max(8 * 1024 * 1024),
          })
          .strict()
          .parse(await r.json());
        if (
          payload.documentId !== invoice.documentId ||
          payload.filename !== invoice.filename ||
          payload.sha256 !== invoice.sha256
        )
          throw new Error('Invoice identity mismatch');
        bytes = Uint8Array.from(atob(payload.contentBase64), (c) =>
          c.charCodeAt(0),
        ).buffer;
      } catch {
        throw new ApiError(502, 'INVALID_PDF');
      }
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (b) => b.toString(16).padStart(2, '0'),
      ).join('');
      if (
        new TextDecoder().decode(bytes.slice(0, 5)) !== '%PDF-' ||
        hash !== invoice.sha256
      )
        throw new ApiError(502, 'INVALID_PDF');
      return new Blob([bytes], { type: 'application/pdf' });
    },
    { headers: auth(token) },
    signal,
  );
  const latest = await getSession(snapshot.sessionId, token, signal);
  const d = latest.documents.find((d) => d.documentId === invoice.documentId);
  if (
    latest.endedAt ||
    latest.revision !== snapshot.revision ||
    !d ||
    d.stage === 'cancelled' ||
    d.sha256 !== invoice.sha256 ||
    d.filename !== invoice.filename
  )
    throw new ApiError(409, 'STALE_INVOICE');
  if (signal?.aborted || (isCurrent && !isCurrent()))
    throw new ApiError(0, 'ABORTED');
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = invoice.filename;
  try {
    document.body.append(a);
    a.click();
  } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
