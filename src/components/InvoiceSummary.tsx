import { Download, FileText } from 'lucide-react';
import { moneyText } from '../order-format';
import type { Snapshot } from '../api';
import { paymentText } from '../presentation';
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
  const pending = view.pending;
  return (
    <section
      className="cabinet-panel cabinet-invoice"
      aria-labelledby="invoice-heading"
    >
      <h2 id="invoice-heading" className="cabinet-eyebrow">
        {invoice.status === 'issued' ? 'Сумма счёта' : 'Предварительная сумма'}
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
      {invoice.status === 'issued' && (
        <p className="cabinet-description cabinet-invoice-scope">
          За {invoice.matched} из {view.count} позиций
        </p>
      )}
      <div className="cabinet-progress-block">
        <p className="cabinet-progress-label">
          Подобрано {view.matched} из {view.count} позиций
        </p>
        {view.count > 0 ? (
          <progress
            className="cabinet-progress"
            value={view.matched}
            max={view.count}
            aria-label="Подобрано позиций"
          />
        ) : (
          <p className="cabinet-description">В заявке пока нет позиций.</p>
        )}
        {pending > 0 && (
          <p className="cabinet-pending">
            {view.matched === 0
              ? 'Все позиции ожидают подбора. Сумма появится после уточнения цен.'
              : invoice.status === 'issued'
                ? 'Не включено в счёт: ' +
                  pending +
                  '. Эти позиции не входят в оплату и отгрузку.'
                : 'Не включено в предварительную сумму: ' +
                  pending +
                  '. Итог может измениться после подбора.'}
          </p>
        )}
      </div>
      <dl className="cabinet-payment">
        <div>
          <dt>Оплата</dt>
          <dd>{paymentText(view)}</dd>
        </div>
        {view.paidKopecks !== null && (
          <div>
            <dt>Оплачено</dt>
            <dd>{moneyText(view.paidKopecks)}</dd>
          </div>
        )}
        <div>
          <dt>Отгрузка</dt>
          <dd>
            {view.fulfillmentStatus === 'shipped'
              ? 'Отгружено позиций: ' + view.matched
              : view.fulfillmentStatus === 'preparing'
                ? 'Подготовка'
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
                <p>
                  {invoice.status === 'preliminary'
                    ? 'Предварительный счёт '
                    : 'Счёт '}
                  {invoice.number} · PDF
                </p>
                <span>Позиций: {invoice.matched}</span>
                {invoice.issuedAt && (
                  <span>
                    Выставлен{' '}
                    <time dateTime={invoice.issuedAt}>
                      {new Date(invoice.issuedAt).toLocaleString('ru-RU', {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </time>
                  </span>
                )}
              </div>
            </div>
            <p className="cabinet-training-note">Не для оплаты</p>
            <button
              type="button"
              className="cabinet-download"
              disabled={disabled || busy}
              onClick={onDownload}
            >
              <Download size={18} aria-hidden="true" />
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
              {view.count === 0
                ? 'Добавьте позиции для дальнейшей обработки.'
                : view.matched === 0
                  ? 'Сначала необходимо подобрать товары и уточнить цены.'
                  : 'Счёт будет доступен после выставления.'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}
