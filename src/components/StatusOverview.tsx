import { useEffect, useState } from 'react';
import { Check, ArrowRight } from 'lucide-react';
import type { Snapshot } from '../api';
import { statusCopy } from '../presentation';

export default function StatusOverview({ snapshot }: { snapshot: Snapshot }) {
  const index = snapshot.stages.findIndex((s) => s.id === snapshot.stage),
    current = snapshot.stages[index];
  const copy = statusCopy(snapshot);
  return (
    <section
      className="cabinet-panel cabinet-status"
      aria-labelledby="processing-heading"
    >
      <p className="cabinet-eyebrow">
        Этап {index + 1} из {snapshot.stages.length}
      </p>
      <h2 id="processing-heading">{current.label}</h2>
      <p className="cabinet-description">{copy.description}</p>
      {snapshot.history.at(-1) && (
        <p className="cabinet-last-change">
          Последнее изменение:{' '}
          <time dateTime={snapshot.history.at(-1)!.at}>
            {new Date(snapshot.history.at(-1)!.at).toLocaleString('ru-RU', {
              dateStyle: 'short',
              timeStyle: 'short',
            })}
          </time>
        </p>
      )}
      <dl className="cabinet-next">
        <div>
          <dt>
            <ArrowRight size={16} aria-hidden="true" /> Далее
          </dt>
          <dd>{copy.next}</dd>
        </div>
        <div>
          <dt>От вас</dt>
          <dd>{copy.action}</dd>
        </div>
      </dl>
    </section>
  );
}
export function StageTimeline({
  snapshot,
  open,
  onToggle,
}: {
  snapshot: Snapshot;
  open: boolean;
  onToggle: () => void;
}) {
  const index = snapshot.stages.findIndex((s) => s.id === snapshot.stage);
  const [wide, setWide] = useState(
    () => matchMedia('(min-width: 1024px)').matches,
  );
  useEffect(() => {
    const q = matchMedia('(min-width: 1024px)');
    const update = () => setWide(q.matches);
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, []);
  return (
    <section
      className="cabinet-panel cabinet-timeline"
      aria-labelledby="timeline-heading"
    >
      <h2 id="timeline-heading">Этапы обработки</h2>
      {!wide && (
        <button
          type="button"
          className="cabinet-control cabinet-disclosure"
          aria-expanded={open}
          aria-controls="buyer-timeline"
          onClick={onToggle}
        >
          Все этапы обработки · {index + 1} из {snapshot.stages.length}{' '}
          <span aria-hidden="true">{open ? '−' : '+'}</span>
        </button>
      )}
      <div id="buyer-timeline" hidden={!wide && !open}>
        <ol
          className="cabinet-steps"
          role="list"
          aria-label="Этапы обработки заявки"
        >
          {snapshot.stages.map((entry, i) => {
            const state =
              i < index ? 'done' : i === index ? 'current' : 'future';
            return (
              <li
                key={entry.id}
                className={'cabinet-step cabinet-step--' + state}
                aria-current={state === 'current' ? 'step' : undefined}
              >
                <span className="cabinet-step-marker">
                  <span>{i + 1}</span>
                  {state === 'done' && <Check size={14} aria-hidden="true" />}
                </span>
                <div className="cabinet-step-copy">
                  <span className="cabinet-step-name">{entry.label}</span>
                  <span className="cabinet-step-state">
                    {state === 'done'
                      ? 'Пройден'
                      : state === 'current'
                        ? 'Текущий'
                        : i === index + 1
                          ? 'Следующий'
                          : 'Предстоит'}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
