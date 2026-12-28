import type { Snapshot } from './api';
// Server supplies factual copy, including actual invoice availability and dynamic counts.
export function statusCopy(snapshot: Snapshot) {
  return snapshot.stages.find((s) => s.id === snapshot.stage)!;
}
export function paymentText(view: Snapshot['view']): string {
  return view.paymentLabel;
}
