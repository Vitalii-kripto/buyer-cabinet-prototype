import type { Snapshot } from './api';

// Presentation only: all status, totals and permissions remain server-authoritative.
export function statusCopy(snapshot: Snapshot) {
  const { matched, count, pending } = snapshot.view;
  const rest =
    pending === 1
      ? 'Одна позиция остаётся в подборе и не входит в счёт.'
      : `В подборе: ${pending} позиций.`;
  const summary = `Подобрано ${matched} из ${count} позиций. ${rest}`;
  const noAction = 'От вас пока ничего не требуется.';
  const entries = {
    received: {
      description: 'Мы получили вашу заявку. Все позиции ожидают подбора.',
      next: 'Подберём товары и уточним цены и сроки.',
      action: noAction,
    },
    matching: {
      description: summary + ' Итог может измениться.',
      next: 'Подготовим предложение по подобранным позициям.',
      action: noAction + ' Можно ознакомиться с предварительным счётом.',
    },
    offer: {
      description: 'Предложение готово. ' + summary + ' Итог может измениться.',
      next: 'Подготовим счёт по оценённым позициям.',
      action: 'Ознакомьтесь с предложением.',
    },
    invoiced: {
      description: 'Счёт доступен. ' + summary + ' Итог может измениться.',
      next: 'Ожидается подтверждение оплаты.',
      action: 'Скачайте счёт для ознакомления. Не для оплаты.',
    },
    paid: {
      description: `Оплата отмечена по ${matched} позициям счёта. ${rest}`,
      next: 'Начнём подготовку оплаченных позиций к отгрузке.',
      action: noAction,
    },
    preparing: {
      description: `Комплектуем ${matched} позиций счёта. ${rest}`,
      next: 'Подготовленные позиции будут переданы к отгрузке.',
      action: noAction,
    },
    shipped: {
      description: `Отмечена отгрузка ${matched} позиций счёта. ${rest}`,
      next: 'Обработка позиций счёта завершена.',
      action: noAction,
    },
  };
  return entries[snapshot.stage];
}

export function paymentText(view: Snapshot['view']): string {
  return view.paymentStatus === 'paid' ? 'Оплачено' : view.paymentLabel;
}
