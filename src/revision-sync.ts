// Native same-origin storage events are an invalidation transport, never a data source.
// The workspace itself already requires usable localStorage. No polling fallback.
export const revisionKey = 'buyer-cabinet-v3-workspace-v3:revision';
export type RevisionHint = { sessionId: string; revision: number };
export function parseHint(
  value: string | null,
  sessionId: string,
): RevisionHint | null {
  if (value === null) return null;
  try {
    const h: unknown = JSON.parse(value);
    if (
      !h ||
      typeof h !== 'object' ||
      Array.isArray(h) ||
      Object.keys(h).length !== 2 ||
      !('sessionId' in h) ||
      !('revision' in h) ||
      h.sessionId !== sessionId ||
      typeof h.revision !== 'number' ||
      !Number.isSafeInteger(h.revision) ||
      h.revision < 0
    )
      return null;
    return { sessionId, revision: h.revision };
  } catch {
    return null;
  }
}
export function publishRevision(sessionId: string, revision: number): boolean {
  try {
    localStorage.setItem(revisionKey, JSON.stringify({ sessionId, revision }));
    return true;
  } catch {
    return false;
  }
}
export function subscribeRevision(
  sessionId: string,
  onRevision: (revision: number) => void,
): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key !== revisionKey) return;
    try {
      if (event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    const hint = parseHint(event.newValue, sessionId);
    if (hint) onRevision(hint.revision);
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}
// A higher untrusted hint is consumed once, not a requirement to retry until that revision exists.
// Keep a bounded recent-set: an invented high hint must not suppress later real lower revisions.
export type RefreshTicket = { revision: number | null; force: boolean };
export class InvalidationQueue {
  private seen = new Set<number>();
  private revision: number | null = null;
  private force = false;
  hint(revision: number, confirmed: number): boolean {
    if (
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      revision <= confirmed ||
      this.seen.has(revision)
    )
      return false;
    this.seen.add(revision);
    if (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!);
    this.revision = Math.max(this.revision ?? -1, revision);
    return true;
  }
  request() {
    this.force = true;
  }
  take(confirmed: number): RefreshTicket | null {
    for (const r of this.seen) if (r <= confirmed) this.seen.delete(r);
    const ticket = { revision: this.revision, force: this.force };
    this.revision = null;
    this.force = false;
    return ticket.force ||
      (ticket.revision !== null && ticket.revision > confirmed)
      ? ticket
      : null;
  }
  restore(ticket: RefreshTicket) {
    if (ticket.revision !== null)
      this.revision = Math.max(this.revision ?? -1, ticket.revision);
  }
}
