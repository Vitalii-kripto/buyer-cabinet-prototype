import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession, resetSession } from './api';
import {
  openWorkspace,
  replaceWorkspace,
  resetWorkspace,
  workspaceKey,
  readWorkspace,
  workspaceMatches,
} from './workspace';

vi.mock('./api', () => ({ createSession: vi.fn(), resetSession: vi.fn() }));
const create = vi.mocked(createSession);
const reset = vi.mocked(resetSession);
const first = 'c8e98da0-228a-4e31-92bb-54d4f3cd537c';
const second = '2b09c9e2-dd5c-40ec-b6ca-6a6e41957d99';
function credentials(sessionId: string) {
  return {
    sessionId,
    readerToken: 'test-reader',
    employeeToken: 'test-employee',
    expiresAt: '2099-01-01T00:00:00Z',
  };
}
function created(id: string) {
  return {
    ...credentials(id),
    snapshot: {} as Awaited<ReturnType<typeof createSession>>['snapshot'],
  };
}
let store: Map<string, string>;
let queue: Promise<unknown>;
let reservations: number;
beforeEach(() => {
  store = new Map();
  queue = Promise.resolve();
  reservations = 0;
  create.mockReset();
  reset.mockReset();
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  });
  vi.stubGlobal('navigator', {
    locks: {
      request: (
        _name: string,
        options: { ifAvailable?: boolean },
        callback: (lock: object | null) => unknown,
      ) => {
        if (options.ifAvailable && reservations > 0)
          return Promise.resolve().then(() => callback(null));
        reservations++;
        const result = queue
          .then(() => callback({}))
          .finally(() => {
            reservations--;
          });
        queue = result.catch(() => {});
        return result;
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
describe('shared workspace lifecycle', () => {
  it('shares concurrent bootstrap and stores capability only', async () => {
    create.mockResolvedValue(created(first));
    const [a, b] = await Promise.all([openWorkspace(), openWorkspace()]);
    expect(a.credentials.sessionId).toBe(first);
    expect(b.raw).toBe(a.raw);
    expect(create).toHaveBeenCalledExactlyOnceWith('matching');
    expect(Object.keys(JSON.parse(a.raw)).sort()).toEqual([
      'employeeToken',
      'expiresAt',
      'readerToken',
      'sessionId',
    ]);
    await openWorkspace();
    expect(create).toHaveBeenCalledTimes(1);
  });
  it('serializes simultaneous server resets and adopts replacement', async () => {
    const old = JSON.stringify(credentials(first));
    store.set(workspaceKey, old);
    reset.mockResolvedValue(created(second));
    const [a, b] = await Promise.all([
      resetWorkspace(old, 5),
      resetWorkspace(old, 5),
    ]);
    expect(a.credentials.sessionId).toBe(second);
    expect(a.raw).toBe(b.raw);
    expect(reset).toHaveBeenCalledExactlyOnceWith(first, 'test-employee', 5);
    expect(create).not.toHaveBeenCalled();
    expect(workspaceMatches(old)).toBe(false);
  });
  it('does not retry ambiguous server reset even from a queued contender', async () => {
    const old = JSON.stringify(credentials(first));
    store.set(workspaceKey, old);
    reset.mockRejectedValue(new Error('lost response'));
    const results = await Promise.allSettled([
      resetWorkspace(old, 5),
      resetWorkspace(old, 5),
    ]);
    expect(results.every((x) => x.status === 'rejected')).toBe(true);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(store.get(workspaceKey)).toBe(old);
  });
  it('retains old capability envelope if confirmed server reset cannot store replacement', async () => {
    const old = JSON.stringify(credentials(first));
    store.set(workspaceKey, old);
    reset.mockResolvedValue(created(second));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw Error('quota');
      },
    });
    await expect(resetWorkspace(old, 3)).rejects.toMatchObject({
      kind: 'reset',
    });
    expect(store.get(workspaceKey)).toBe(old);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
  it('never silently overwrites malformed or expired storage', async () => {
    store.set(workspaceKey, 'malformed');
    await expect(openWorkspace()).rejects.toMatchObject({ kind: 'invalid' });
    store.set(
      workspaceKey,
      JSON.stringify({
        ...credentials(first),
        expiresAt: '2000-01-01T00:00:00Z',
      }),
    );
    await expect(openWorkspace()).rejects.toMatchObject({ kind: 'expired' });
    expect(create).not.toHaveBeenCalled();
  });
  it('fails closed without Web Locks or with inaccessible storage', async () => {
    vi.stubGlobal('navigator', {});
    await expect(openWorkspace()).rejects.toMatchObject({
      kind: 'unsupported',
    });
    expect(create).not.toHaveBeenCalled();
  });
  it('does not overwrite a storage change that occurs during provisioning', async () => {
    create.mockImplementation(async () => {
      store.set(workspaceKey, JSON.stringify(credentials(second)));
      return created(first);
    });
    await expect(openWorkspace()).rejects.toMatchObject({ kind: 'changed' });
    expect(readWorkspace().credentials.sessionId).toBe(second);
  });
  it('does not claim success if storage commit fails', async () => {
    const old = JSON.stringify(credentials(first));
    store.set(workspaceKey, old);
    create.mockResolvedValue(created(second));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: () => {
        throw new Error('quota');
      },
    });
    await expect(replaceWorkspace(old, 'received')).rejects.toMatchObject({
      kind: 'unsupported',
    });
    expect(store.get(workspaceKey)).toBe(old);
  });
});
