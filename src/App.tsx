import { useState } from 'react';
import { Package } from 'lucide-react';
import { getView, initialStage, order, stages } from './order';
import type { Stage } from './order';
import StatusOverview from './components/StatusOverview';
import InvoiceSummary from './components/InvoiceSummary';
import PayerDetails from './components/PayerDetails';
import Positions from './components/Positions';

export default function App() {
  const [stage, setStage] = useState<Stage>(initialStage);
  const view = getView(stage);
  const current = stages.find((entry) => entry.id === stage)!;

  return (
    <>
      <header className="cabinet-header">
        <div className="cabinet-header-inner">
          <div className="cabinet-brand">
            <span className="cabinet-brand-icon">
              <Package size={20} aria-hidden="true" />
            </span>
            <span>Кабинет покупателя</span>
          </div>
          <span className="cabinet-header-note">Учебный прототип</span>
        </div>
      </header>
      <main className="cabinet-main">
        <div className="cabinet-heading">
          <h1>Заявка № {order.number}</h1>
          <p>{order.payer.name}</p>
        </div>
        <div className="cabinet-demo">
          <div className="cabinet-demo-copy">
            <label htmlFor="demo-stage">Демонстрация этапов</label>
            <p id="demo-description">
              Только демонстрация — данные заявки не меняются.
            </p>
          </div>
          <select
            id="demo-stage"
            value={stage}
            aria-describedby="demo-description"
            onChange={(event) => {
              const selected = stages.find(
                (entry) => entry.id === event.target.value,
              );
              if (selected) setStage(selected.id);
            }}
          >
            {stages.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </div>
        <p className="sr-only" role="status" aria-atomic="true">
          {current.label}. Подобрано {view.matched} из {view.count}.{' '}
          {view.invoiceAvailable
            ? 'Учебный счёт доступен.'
            : 'Счёт пока недоступен.'}
        </p>
        <div className="cabinet-overview">
          <StatusOverview stage={stage} />
          <InvoiceSummary view={view} />
        </div>
        <Positions key={stage} items={view.items} />
        <PayerDetails />
        <footer className="cabinet-footer">
          Учебный прототип · данные вымышлены
        </footer>
      </main>
    </>
  );
}
