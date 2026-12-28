import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InvalidationQueue,
  parseHint,
  publishRevision,
  revisionKey,
  subscribeRevision,
} from './revision-sync';
const id = 'c8e98da0-228a-4e31-92bb-54d4f3cd537c';
const other = '2b09c9e2-dd5c-40ec-b6ca-6a6e41957d99';
const hint = (revision: number) => JSON.stringify({ sessionId: id, revision });
afterEach(() => vi.unstubAllGlobals());
describe('revision invalidation', () => {
  it('accepts only exact identity and safe revision; rejects extra business data', () => {
    expect(parseHint(hint(3), id)).toEqual({ sessionId: id, revision: 3 });
    for (const value of [
      null,
      'bad',
      '[]',
      'null',
      '{}',
      JSON.stringify({ sessionId: other, revision: 3 }),
      JSON.stringify({ sessionId: id, revision: -1 }),
      JSON.stringify({ sessionId: id, revision: 1.5 }),
      JSON.stringify({ sessionId: id, revision: 1e30 }),
      JSON.stringify({ sessionId: id, revision: '3' }),
      JSON.stringify({ sessionId: id, revision: 3, token: 'no' }),
    ])
      expect(parseHint(value, id)).toBeNull();
  });
  it('coalesces higher pending revisions and ignores confirmed/duplicate notices', () => {
    const q = new InvalidationQueue();
    expect(q.hint(2, 2)).toBe(false);
    expect(q.hint(4, 2)).toBe(true);
    expect(q.hint(3, 2)).toBe(true);
    expect(q.hint(4, 2)).toBe(false);
    expect(q.take(2)).toEqual({ revision: 4, force: false });
    expect(q.take(2)).toBeNull();
    expect(q.hint(4, 2)).toBe(false);
  });
  it('consumes a fabricated higher revision once without starving later real revisions', () => {
    const q = new InvalidationQueue();
    q.hint(999999, 1);
    expect(q.take(1)?.revision).toBe(999999);
    expect(q.take(1)).toBeNull();
    expect(q.hint(2, 1)).toBe(true);
    expect(q.take(1)?.revision).toBe(2);
  });
  it('drains notices after a busy response and skips already satisfied revision', () => {
    const q = new InvalidationQueue();
    q.hint(2, 1);
    const first = q.take(1)!;
    q.hint(3, 1);
    expect(first.revision).toBe(2);
    expect(q.take(2)?.revision).toBe(3);
    q.hint(4, 3);
    expect(q.take(4)).toBeNull();
  });
  it('restores consumed hint when a write/download aborts GET', () => {
    const q = new InvalidationQueue();
    q.hint(3, 1);
    const ticket = q.take(1)!;
    q.hint(4, 1);
    q.restore(ticket);
    expect(q.take(2)?.revision).toBe(4);
    q.hint(5, 4);
    const second = q.take(4)!;
    q.restore(second);
    expect(q.take(5)).toBeNull();
  });
  it('coalesces recovery requests without a timer or endless retry', () => {
    const q = new InvalidationQueue();
    q.request();
    q.request();
    expect(q.take(7)).toEqual({ revision: null, force: true });
    expect(q.take(7)).toBeNull();
  });
  it('publishes only identity/revision and explicitly reports storage failure', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { setItem });
    expect(publishRevision(id, 3)).toBe(true);
    expect(setItem).toHaveBeenCalledExactlyOnceWith(revisionKey, hint(3));
    setItem.mockImplementation(() => {
      throw Error('quota');
    });
    expect(publishRevision(id, 4)).toBe(false);
  });
  it('subscribes once, ignores unrelated storage events and cleans up', () => {
    const storage = {},
      windowTarget = new EventTarget();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', windowTarget);
    const callback = vi.fn(),
      unsubscribe = subscribeRevision(id, callback);
    const event = (key: string, value: string, storageArea: object) =>
      Object.assign(new Event('storage'), {
        key,
        newValue: value,
        storageArea,
      });
    windowTarget.dispatchEvent(event('other', hint(1), storage));
    windowTarget.dispatchEvent(event(revisionKey, hint(1), {}));
    windowTarget.dispatchEvent(
      event(
        revisionKey,
        JSON.stringify({ sessionId: other, revision: 2 }),
        storage,
      ),
    );
    windowTarget.dispatchEvent(event(revisionKey, hint(2), storage));
    expect(callback).toHaveBeenCalledExactlyOnceWith(2);
    unsubscribe();
    windowTarget.dispatchEvent(event(revisionKey, hint(3), storage));
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
