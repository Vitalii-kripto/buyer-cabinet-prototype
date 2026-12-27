import { useState } from 'react';
import { CircleCheck } from 'lucide-react';

// Infrastructure smoke screen only; replace after reading the actual brief.
export default function App() {
  const [checked, setChecked] = useState(false);
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-5 p-6">
      <CircleCheck aria-hidden="true" className="size-10 text-emerald-600" />
      <h1 className="text-3xl font-semibold">Кабинет покупателя</h1>
      <p>
        Стартовая среда. Функциональность будет определена техническим заданием.
      </p>
      <button
        type="button"
        onClick={() => setChecked(true)}
        className="w-fit rounded-lg bg-slate-900 px-4 py-3 text-white focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        Проверить интерактивность
      </button>
      <p role="status">{checked ? 'Интерактивность подтверждена' : ''}</p>
    </main>
  );
}
