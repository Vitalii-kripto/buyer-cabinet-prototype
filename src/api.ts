import { z } from 'zod';
import { snapshotSchema, demoSessionSchema, originalPdfSha } from './types';
import type {
  Snapshot,
  DemoSession,
  AddItemInput,
  PatchItemInput,
} from './types';
export type {
  Stage,
  Item,
  StageDetails,
  Snapshot,
  DemoSession,
  HistoryEntry,
  AddItemInput,
  OfferInput,
  PatchItemInput,
  InvoiceDocument,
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
const prefix = '/api/v2';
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
export function advance(
  id: string,
  token: string,
  expectedRevision: number,
  confirmed = false,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/advance',
    post({ expectedRevision, confirmed }, token),
    signal,
  );
}
export function addItem(
  id: string,
  token: string,
  input: AddItemInput,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/items',
    post({ ...input, expectedRevision }, token),
    signal,
  );
}
export function editItem(
  id: string,
  token: string,
  itemId: number,
  input: PatchItemInput,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/items/' + encodeURIComponent(itemId),
    { ...post({ ...input, expectedRevision }, token), method: 'PATCH' },
    signal,
    true,
  );
}
export function removeItem(
  id: string,
  token: string,
  itemId: number,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/items/' +
      encodeURIComponent(itemId) +
      '?expectedRevision=' +
      encodeURIComponent(expectedRevision),
    { method: 'DELETE', headers: auth(token) },
    signal,
  );
}
export function cancelInvoice(
  id: string,
  token: string,
  expectedRevision: number,
  signal?: AbortSignal,
) {
  return mutate(
    id,
    expectedRevision,
    '/invoice/cancel',
    post({ expectedRevision, confirmed: true }, token),
    signal,
  );
}
export async function downloadInvoice(
  snapshot: Snapshot,
  token?: string,
  signal?: AbortSignal,
  isCurrent?: () => boolean,
): Promise<void> {
  if (!snapshot.view.invoiceAvailable)
    throw new ApiError(409, 'INVOICE_UNAVAILABLE');
  if (!token) throw new ApiError(401, 'MISSING_CAPABILITY');
  const path = sessionPath(snapshot.sessionId) + '/invoice';
  const invoice = snapshot.invoice;
  if (!invoice.sha256 || !/^invoice-[A-Za-z0-9-]+\.pdf$/.test(invoice.filename))
    throw new ApiError(502, 'INVALID_PDF');
  const blob = await request(
    path,
    async (r) => {
      if (
        !/^application\/pdf(?:;|$)/i.test(r.headers.get('content-type') ?? '')
      )
        throw new ApiError(502, 'INVALID_PDF');
      const bytes = await r.arrayBuffer();
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (b) => b.toString(16).padStart(2, '0'),
      ).join('');
      const header = new TextDecoder().decode(bytes.slice(0, 5));
      if (
        header !== '%PDF-' ||
        hash !== invoice.sha256 ||
        (invoice.status === 'preliminary' &&
          (bytes.byteLength !== 79481 || hash !== originalPdfSha))
      )
        throw new ApiError(502, 'INVALID_PDF');
      return new Blob([bytes], { type: 'application/pdf' });
    },
    { headers: auth(token) },
    signal,
  );
  const latest = await getSession(snapshot.sessionId, token, signal);
  if (
    latest.revision !== snapshot.revision ||
    latest.invoice.documentId !== invoice.documentId ||
    latest.invoice.sha256 !== invoice.sha256 ||
    !latest.view.invoiceAvailable
  )
    throw new ApiError(409, 'STALE_INVOICE');
  if (signal?.aborted || (isCurrent && !isCurrent()))
    throw new ApiError(0, 'ABORTED');
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = snapshot.invoice.filename;
  try {
    document.body.append(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
