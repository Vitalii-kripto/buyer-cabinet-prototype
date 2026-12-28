import { createSession, resetSession } from './api';
import { sessionCredentialsSchema } from './types';
import type { SessionCredentials } from './types';

export const workspaceKey = 'buyer-cabinet-v3-workspace-v3';
const lockName = workspaceKey + ':provision';
export class WorkspaceError extends Error {
  constructor(
    public readonly kind:
      'unsupported' | 'invalid' | 'expired' | 'changed' | 'create' | 'reset',
  ) {
    super('Workspace unavailable');
    this.name = 'WorkspaceError';
  }
}
export function rawWorkspace(): string | null {
  try {
    return localStorage.getItem(workspaceKey);
  } catch {
    throw new WorkspaceError('unsupported');
  }
}
export function decodeWorkspace(raw: string | null): SessionCredentials {
  if (raw === null) throw new WorkspaceError('invalid');
  let result: SessionCredentials;
  try {
    result = sessionCredentialsSchema.parse(JSON.parse(raw));
  } catch {
    throw new WorkspaceError('invalid');
  }
  if (Date.parse(result.expiresAt) <= Date.now())
    throw new WorkspaceError('expired');
  return result;
}
export function workspaceMatches(raw: string): boolean {
  try {
    return rawWorkspace() === raw;
  } catch {
    return false;
  }
}
export type Workspace = { raw: string; credentials: SessionCredentials };
function requireLocks() {
  if (
    !globalThis.isSecureContext ||
    !navigator.locks ||
    typeof navigator.locks.request !== 'function'
  )
    throw new WorkspaceError('unsupported');
  return navigator.locks;
}
export function readWorkspace(): Workspace {
  requireLocks();
  const raw = rawWorkspace();
  const credentials = decodeWorkspace(raw);
  return { raw: raw!, credentials };
}
async function provision(
  initialStage: 'matching' | 'received',
  expected: string | null,
): Promise<Workspace> {
  // The caller holds the origin's exclusive Web Lock. Do not abort a create merely because StrictMode remounts.
  let result;
  try {
    result = await createSession(initialStage);
  } catch {
    throw new WorkspaceError('create');
  }
  return commitWorkspace(result, expected);
}
function commitWorkspace(
  result: Awaited<ReturnType<typeof createSession>>,
  expected: string | null,
): Workspace {
  const { sessionId, readerToken, employeeToken, expiresAt } = result;
  const credentials = sessionCredentialsSchema.parse({
    sessionId,
    readerToken,
    employeeToken,
    expiresAt,
  });
  if (rawWorkspace() !== expected) throw new WorkspaceError('changed');
  const raw = JSON.stringify(credentials);
  try {
    localStorage.setItem(workspaceKey, raw);
  } catch {
    throw new WorkspaceError('unsupported');
  }
  if (rawWorkspace() !== raw) throw new WorkspaceError('changed');
  return { raw, credentials };
}
// Contending tabs may adopt a successful provisioning result, but may not retry an
// uncertain POST performed by the lock owner. Only a new deliberate attempt can retry.
async function withProvisionLock(
  owner: () => Promise<Workspace>,
  afterOwner: () => Workspace,
): Promise<Workspace> {
  const locks = requireLocks();
  const result = await locks.request(
    lockName,
    { mode: 'exclusive', ifAvailable: true },
    (lock) => (lock ? owner() : undefined),
  );
  if (result) return result;
  return locks.request(lockName, { mode: 'exclusive' }, afterOwner);
}
let opening: Promise<Workspace> | null = null;
export function openWorkspace(): Promise<Workspace> {
  // StrictMode and same-document callers share one promise; other tabs serialize via Web Locks.
  if (opening) return opening;
  opening = withProvisionLock(
    async () => {
      const raw = rawWorkspace();
      return raw === null
        ? provision('matching', null)
        : { raw, credentials: decodeWorkspace(raw) };
    },
    () => {
      if (rawWorkspace() === null) throw new WorkspaceError('create');
      return readWorkspace();
    },
  ).finally(() => {
    opening = null;
  });
  return opening;
}
export async function replaceWorkspace(
  expected: string | null,
  initialStage: 'matching' | 'received',
): Promise<Workspace> {
  const adoptChanged = () => {
    const actual = rawWorkspace();
    if (actual === expected) throw new WorkspaceError('create');
    if (actual === null) throw new WorkspaceError('changed');
    return { raw: actual, credentials: decodeWorkspace(actual) };
  };
  return withProvisionLock(async () => {
    const actual = rawWorkspace();
    return actual === expected
      ? provision(initialStage, expected)
      : adoptChanged();
  }, adoptChanged);
}

export async function resetWorkspace(
  expected: string,
  revision: number,
): Promise<Workspace> {
  const adoptChanged = () => {
    const actual = rawWorkspace();
    if (actual === expected || actual === null)
      throw new WorkspaceError('reset');
    return readWorkspace();
  };
  return withProvisionLock(async () => {
    if (rawWorkspace() !== expected) return adoptChanged();
    const old = decodeWorkspace(expected);
    try {
      const result = await resetSession(
        old.sessionId,
        old.employeeToken,
        revision,
      );
      return commitWorkspace(result, expected);
    } catch {
      throw new WorkspaceError('reset');
    }
  }, adoptChanged);
}
