import type { Snapshot } from '../api';

export default function PayerDetails({ payer }: { payer: Snapshot['payer'] }) {
  return (
    <section className="cabinet-payer" aria-labelledby="payer-heading">
      <h2 id="payer-heading">Реквизиты плательщика</h2>
      <div className="cabinet-panel">
        <dl className="cabinet-payer-grid">
          <div>
            <dt>Организация</dt>
            <dd>{payer.name}</dd>
          </div>
          <div>
            <dt>ИНН</dt>
            <dd>{payer.inn}</dd>
          </div>
          <div>
            <dt>КПП</dt>
            <dd>{payer.kpp}</dd>
          </div>
          <div>
            <dt>Адрес</dt>
            <dd>{payer.address}</dd>
          </div>
          <div>
            <dt>Электронная почта</dt>
            <dd>{payer.email}</dd>
          </div>
        </dl>
        <p className="cabinet-payer-note">
          Вымышленные учебные реквизиты. Не для реальных платежей.
        </p>
      </div>
    </section>
  );
}
