import { Download, FileText } from 'lucide-react';
import { invoiceHref, moneyText, order } from '../order';
import type { getView } from '../order';

const pluralRules = new Intl.PluralRules('ru-RU');

function pendingMessage(count: number): string {
  const form = pluralRules.select(count);
  const label =
    form === 'one'
      ? 'позиция пока не включена'
      : form === 'few'
        ? 'позиции пока не включены'
        : 'позиций пока не включены';
  return `${count} ${label} в сумму. Итог может измениться после подбора.`;
}

export default function InvoiceSummary({
  view,
}: {
  view: ReturnType<typeof getView>;
}) {
  return (
    <section
      className="cabinet-panel cabinet-invoice"
      aria-labelledby="invoice-heading"
    >
      <h2 id="invoice-heading" className="cabinet-eyebrow">
        Предварительная сумма
      </h2>
      <p
        className={
          view.totalKopecks === null
            ? 'cabinet-total cabinet-total--unknown'
            : 'cabinet-total'
        }
      >
        {view.totalKopecks === null
          ? 'Ещё не рассчитана'
          : moneyText(view.totalKopecks)}
      </p>
      <div className="cabinet-progress-block">
        <p className="cabinet-progress-label">
          Подобрано {view.matched} из {view.count} позиций
        </p>
        <progress
          className="cabinet-progress"
          value={view.matched}
          max={view.count}
          aria-label="Подобрано позиций"
        />
        {view.pending > 0 && (
          <p className="cabinet-pending">
            {view.matched === 0
              ? 'Все позиции ожидают подбора. Сумма появится после уточнения цен.'
              : pendingMessage(view.pending)}
          </p>
        )}
      </div>
      <dl className="cabinet-payment">
        <div>
          <dt>Оплата</dt>
          <dd>{view.paymentLabel}</dd>
        </div>
      </dl>
      <div className="cabinet-invoice-document">
        {view.invoiceAvailable ? (
          <>
            <div className="cabinet-document-title">
              <FileText size={20} aria-hidden="true" />
              <div>
                <p>Учебный счёт {order.invoice.number} · PDF</p>
                <span>
                  По {view.matched} из {view.count} позиций
                </span>
              </div>
            </div>
            <p className="cabinet-training-note">Не для оплаты</p>
            <a
              className="cabinet-download"
              href={invoiceHref}
              download={order.invoice.filename}
            >
              <Download size={18} aria-hidden="true" /> Скачать счёт (PDF)
            </a>
          </>
        ) : (
          <>
            <p className="cabinet-document-unavailable">Счёт пока недоступен</p>
            <p className="cabinet-description">
              Сначала необходимо подобрать товары и уточнить цены.
            </p>
          </>
        )}
      </div>
    </section>
  );
}
