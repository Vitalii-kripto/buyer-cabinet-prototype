import { Check, ArrowRight } from 'lucide-react';
import { stages } from '../order';
import type { Stage } from '../order';

export default function StatusOverview({ stage }: { stage: Stage }) {
  const currentIndex = stages.findIndex((entry) => entry.id === stage);
  const current = stages[currentIndex];
  return (
    <section
      className="cabinet-panel cabinet-status"
      aria-labelledby="processing-heading"
    >
      <p className="cabinet-eyebrow">Обработка заявки</p>
      <h2 id="processing-heading">{current.label}</h2>
      <p className="cabinet-description">{current.description}</p>
      <ol
        className="cabinet-steps"
        role="list"
        aria-label="Этапы обработки заявки"
      >
        {stages.map((entry, index) => {
          const state =
            index < currentIndex
              ? 'done'
              : index === currentIndex
                ? 'current'
                : 'future';
          return (
            <li
              key={entry.id}
              className={`cabinet-step cabinet-step--${state}`}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="cabinet-step-marker">
                <span>{index + 1}</span>
                {state === 'done' && <Check size={14} aria-hidden="true" />}
              </span>
              <div className="cabinet-step-copy">
                <span className="cabinet-step-name">{entry.label}</span>
                <span className="cabinet-step-state">
                  {state === 'done'
                    ? 'Пройден'
                    : state === 'current'
                      ? 'Текущий'
                      : 'Далее'}
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <dl className="cabinet-next">
        <div>
          <dt>
            <ArrowRight size={16} aria-hidden="true" /> Далее
          </dt>
          <dd>{current.next}</dd>
        </div>
        <div>
          <dt>От вас</dt>
          <dd>{current.action}</dd>
        </div>
      </dl>
    </section>
  );
}
