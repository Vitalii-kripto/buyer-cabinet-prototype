import type { Snapshot } from '../api';
import { displayDate, statusCopy } from '../presentation';
export default function StatusOverview({
  snapshot: s,
}: {
  snapshot: Snapshot;
}) {
  const v = s.view;
  return (
    <section
      className="cabinet-panel cabinet-status"
      aria-labelledby="processing-heading"
    >
      <p className="cabinet-eyebrow">Состояние заявки</p>
      <h2 id="processing-heading">{v.statusLabel}</h2>
      <p className="cabinet-description">{statusCopy(s)}</p>
      <div className="cabinet-progress-block">
        <p className="cabinet-progress-label">
          Отгружено полностью: {v.fulfilledPositions} из {v.count} позиций
        </p>
        <progress
          className="cabinet-progress"
          value={v.fulfilledPositions}
          max={v.count}
          aria-label="Полностью отгруженные позиции"
        />
      </div>
      <dl className="cabinet-next">
        <div>
          <dt>Подобрано</dt>
          <dd>
            {v.matched} из {v.count} позиций
          </dd>
        </div>
        <div>
          <dt>Ожидают подбора</dt>
          <dd>
            {v.pending} поз. без подбора; {v.excluded} полностью исключено
          </dd>
        </div>
      </dl>
      {s.history.at(-1) && (
        <p className="cabinet-last-change">
          Последнее изменение:{' '}
          <time dateTime={s.history.at(-1)!.at}>
            {displayDate(s.history.at(-1)!.at)}
          </time>
        </p>
      )}
    </section>
  );
}
