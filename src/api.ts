import { z } from 'zod';
import { snapshotSchema, demoSessionSchema } from './types';
import type { Stage, Snapshot, DemoSession } from './types';
export type {
  Stage,
  Item,
  StageDetails,
  Snapshot,
  DemoSession,
  HistoryEntry,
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
const prefix = '/api/v1';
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
export async function getDemo(
  stage: Stage,
  signal?: AbortSignal,
): Promise<Snapshot> {
  const s = await request(
    '/demo?stage=' + encodeURIComponent(stage),
    json(snapshotSchema),
    {},
    signal,
  );
  verify(s.sessionId === null && s.stage === stage);
  return s;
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
export async function advance(
  sessionId: string,
  employeeToken: string,
  expectedRevision: number,
  signal?: AbortSignal,
): Promise<Snapshot> {
  const s = await request(
    sessionPath(sessionId) + '/advance',
    json(snapshotSchema),
    post({ expectedRevision }, employeeToken),
    signal,
  );
  verify(s.sessionId === sessionId && s.revision === expectedRevision + 1);
  return s;
}
export async function downloadInvoice(
  snapshot: Snapshot,
  token?: string,
  signal?: AbortSignal,
  isCurrent?: () => boolean,
): Promise<void> {
  if (!snapshot.view.invoiceAvailable)
    throw new ApiError(409, 'INVOICE_UNAVAILABLE');
  if (snapshot.sessionId && !token)
    throw new ApiError(401, 'MISSING_CAPABILITY');
  const path = snapshot.sessionId
    ? sessionPath(snapshot.sessionId) + '/invoice'
    : '/demo/invoice?stage=' + encodeURIComponent(snapshot.stage);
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
      if (
        bytes.byteLength !== 79481 ||
        hash !==
          '2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd'
      )
        throw new ApiError(502, 'INVALID_PDF');
      return new Blob([bytes], { type: 'application/pdf' });
    },
    { headers: snapshot.sessionId && token ? auth(token) : {} },
    signal,
  );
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
