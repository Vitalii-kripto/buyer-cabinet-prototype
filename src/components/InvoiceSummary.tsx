import { Download, FileText } from 'lucide-react';
import { moneyText } from '../order-format';
import type { Snapshot } from '../api';
const rules = new Intl.PluralRules('ru-RU');
function pendingMessage(snapshot: Snapshot) {
  const v = snapshot.view,
    form = rules.select(v.pending);
  const subject =
    v.pending +
    ' ' +
    (form === 'one' ? 'позиция' : form === 'few' ? 'позиции' : 'позиций');
  const singular = form === 'one';
  if (v.matched === 0)
    return 'Все позиции ожидают подбора. Сумма появится после уточнения цен.';
  if (v.paymentStatus === 'paid') {
    const scope =
      v.fulfillmentStatus === 'shipped'
        ? 'учебную оплату и отгрузку'
        : v.fulfillmentStatus === 'preparing'
          ? 'учебную оплату и подготовку к отгрузке'
          : 'оплаченный учебный счёт';
    return (
      subject +
      (singular
        ? ' остаётся в подборе и не входит в '
        : ' остаются в подборе и не входят в ') +
      scope +
      '.'
    );
  }
  return (
    subject +
    (singular ? ' пока не включена' : ' пока не включены') +
    ' в сумму. Итог всей заявки может измениться после подбора.'
  );
}
export default function InvoiceSummary({
  snapshot,
  disabled,
  busy,
  error,
  onDownload,
}: {
  snapshot: Snapshot;
  disabled: boolean;
  busy: boolean;
  error: string | null;
  onDownload: () => void;
}) {
  const { view, invoice } = snapshot;
  return (
    <section
      className="cabinet-panel cabinet-invoice"
      aria-labelledby="invoice-heading"
    >
      <h2 id="invoice-heading" className="cabinet-eyebrow">
        {view.paymentStatus === 'paid'
          ? 'Сумма учебного счёта'
          : 'Предварительная сумма'}
      </h2>
      <p
        className={
          'cabinet-total' +
          (view.totalKopecks === null ? ' cabinet-total--unknown' : '')
        }
      >
        {view.totalKopecks === null
          ? 'Ещё не рассчитана'
          : moneyText(view.totalKopecks)}
      </p>
      {view.paymentStatus === 'paid' && (
        <p className="cabinet-description cabinet-invoice-scope">
          За {view.matched} из {view.count} позиций
        </p>
      )}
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
          <p className="cabinet-pending">{pendingMessage(snapshot)}</p>
        )}
      </div>
      <dl className="cabinet-payment">
        <div>
          <dt>Оплата</dt>
          <dd>{view.paymentLabel}</dd>
        </div>
        {view.paidKopecks !== null && (
          <div>
            <dt>Оплачено (демо)</dt>
            <dd>{moneyText(view.paidKopecks)}</dd>
          </div>
        )}
        <div>
          <dt>Отгрузка</dt>
          <dd>
            {view.fulfillmentStatus === 'shipped'
              ? 'Отгружены ' + view.matched + ' позиций (демо)'
              : view.fulfillmentStatus === 'preparing'
                ? 'Подготовка (демо)'
                : 'Не начата'}
          </dd>
        </div>
      </dl>
      <div className="cabinet-invoice-document">
        {view.invoiceAvailable ? (
          <>
            <div className="cabinet-document-title">
              <FileText size={20} aria-hidden="true" />
              <div>
                <p>Учебный счёт {invoice.number} · PDF</p>
                <span>
                  За {view.matched} из {view.count} позиций
                </span>
              </div>
            </div>
            <p className="cabinet-training-note">Не для оплаты</p>
            <button
              type="button"
              className="cabinet-download"
              disabled={disabled || busy}
              onClick={onDownload}
            >
              <Download size={18} aria-hidden="true" />{' '}
              {busy ? 'Скачиваем счёт…' : 'Скачать счёт (PDF)'}
            </button>
            {error && (
              <p className="cabinet-error" role="alert">
                {error}
              </p>
            )}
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
