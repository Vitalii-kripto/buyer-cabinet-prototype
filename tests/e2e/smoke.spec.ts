import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

const source = JSON.parse(
  readFileSync(new URL('../../src/data/order.json', import.meta.url), 'utf8'),
) as typeof import('../../src/data/order.json');
const stages = [
  'received',
  'matching',
  'offer',
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
const labels = [
  'Заявка получена',
  'Подбираем товары',
  'Предложение готово',
  'Счёт выставлен',
  'Оплата получена',
  'Готовим к отгрузке',
  'Товары отгружены',
];
const actions = [
  'Начать подбор',
  'Подготовить предложение',
  'Выставить счёт',
  'Подтвердить учебную оплату',
  'Начать подготовку к отгрузке',
  'Отметить учебную отгрузку',
];
const pdfSha =
  '2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd';
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const rub = (kop: number) =>
  norm(
    (kop / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽',
  );
const button = (page: Page) =>
  page.getByRole('button', { name: 'Скачать счёт (PDF)', exact: true });

async function buyer(page: Page, index: number) {
  await expect(page.locator('#processing-heading')).toHaveText(labels[index]);
  await expect(page.locator('.cabinet-content')).toHaveAttribute(
    'aria-busy',
    'false',
  );
  const summary = page.locator('.cabinet-invoice');
  await expect(summary.locator('.cabinet-total')).toHaveText(
    index === 0 ? 'Ещё не рассчитана' : /131\s786\s₽/,
  );
  await expect(summary.getByRole('progressbar')).toHaveAttribute(
    'value',
    index === 0 ? '0' : '9',
  );
  await expect(summary.locator('.cabinet-payment')).toContainText(
    index === 0
      ? 'Счёта ещё нет'
      : index < 4
        ? 'Не оплачено'
        : 'Оплачено (демо)',
  );
  if (index >= 4) {
    await expect(summary.locator('.cabinet-pending')).toContainText(
      '1 позиция остаётся в подборе',
    );
    await expect(summary.locator('.cabinet-payment')).toContainText(
      /131\s786\s₽/,
    );
  }
  if (index === 6)
    await expect(summary.locator('.cabinet-payment')).toContainText(
      'Отгружены 9 позиций',
    );
  if (index === 5)
    await expect(summary.locator('.cabinet-payment')).toContainText(
      'Подготовка (демо)',
    );
  if (index === 0) await expect(button(page)).toHaveCount(0);
  else await expect(button(page)).toBeEnabled();
  const positions = page.getByRole('region', { name: 'Товарные позиции' });
  await expect(positions.locator('[data-item-id]:visible')).toHaveCount(10);
  for (const item of source.items) {
    const text = norm(
      await positions
        .locator(`[data-item-id="${item.id}"]:visible`)
        .innerText(),
    );
    expect(text).toContain(item.clientName);
    expect(text).toContain(item.quantity + ' ' + item.unit);
    if (index === 0 || item.status === 'pending') {
      expect(text).toContain('Предложение пока не подобрано');
      expect(text).toContain('В подборе');
      expect(text).toContain('Не определён');
      expect(text).not.toContain('₽');
    } else {
      for (const value of [
        item.supplierName!,
        item.supplierSku!,
        rub(item.unitPriceKopecks!),
        rub(item.lineTotalKopecks!),
        item.shippingEta!,
      ])
        expect(text).toContain(value);
    }
  }
  const payer = page.getByRole('region', { name: 'Реквизиты плательщика' });
  for (const value of [
    source.payer.name,
    source.payer.inn,
    source.payer.kpp,
    source.payer.address,
    source.payer.email,
  ])
    await expect(payer.getByText(value, { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

async function download(page: Page) {
  await button(page).focus();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('Enter'),
  ]);
  expect(file.suggestedFilename()).toBe('invoice-demo.pdf');
  expect(
    createHash('sha256')
      .update(await readFile((await file.path())!))
      .digest('hex'),
  ).toBe(pdfSha);
}
test('public seven projections, exact items, payment, download and reset', async ({
  page,
}) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await buyer(page, 1);
  const select = page.getByLabel('Выберите этап');
  await expect(select).toHaveValue('matching');
  for (const [i, stage] of stages.entries()) {
    await select.selectOption(stage);
    await buyer(page, i);
  }
  const disclosure = page.getByRole('button', { name: /Все этапы обработки/ });
  if (await disclosure.isVisible()) await disclosure.click();
  await expect(page.locator('.cabinet-step:visible')).toHaveCount(7);
  await expect(
    page.locator('.cabinet-step[aria-current=step]:visible'),
  ).toContainText(labels[6]);
  await download(page);
  await page.reload();
  await buyer(page, 1);
  expect(errors).toEqual([]);
});
test('actual employee workflow, session persistence, isolation and buyer readback', async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/#/employee');
  await page
    .getByRole('button', { name: 'Создать учебную сессию', exact: true })
    .click();
  const panel = page.locator('.employee-panel');
  const second = await browser.newContext();
  try {
    const other = await second.newPage();
    await other.goto('http://127.0.0.1:4173/#/employee');
    await other.getByRole('radio', { name: /Подбираем товары/ }).check();
    await other
      .getByRole('button', { name: 'Создать учебную сессию', exact: true })
      .click();
    await expect(
      other
        .locator('.employee-panel')
        .getByRole('heading', { name: labels[1], exact: true }),
    ).toBeVisible();
    for (const [i, label] of labels.entries()) {
      await expect(
        panel.getByRole('heading', { name: label, exact: true }),
      ).toBeVisible();
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      await expect(panel.locator('.employee-history li')).toHaveCount(i + 1);
      await page.getByRole('link', { name: 'Покупатель', exact: true }).click();
      await buyer(page, i);
      await expect(page.getByLabel('Выберите этап')).toHaveCount(0);
      if (i === 6) {
        await page.reload();
        await buyer(page, 6);
        await download(page);
      }
      await page.getByRole('link', { name: 'Сотрудник', exact: true }).click();
      await expect(
        panel.getByRole('heading', { name: label, exact: true }),
      ).toBeVisible();
      await expect(panel).toHaveAttribute('aria-busy', 'false');
      if (i < 6)
        await panel
          .getByRole('button', { name: actions[i], exact: true })
          .click();
    }
    await expect(panel.locator('.employee-next button:enabled')).toHaveCount(0);
    await expect(panel.locator('.employee-terminal')).toContainText('9 из 10');
    await other.reload();
    await expect(
      other
        .locator('.employee-panel')
        .getByRole('heading', { name: labels[1], exact: true }),
    ).toBeVisible();
    await expect(other.locator('.employee-history li')).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    await second.close();
  }
});
test('responsive layout and failed read has no static fallback', async ({
  page,
}) => {
  await page.goto('/');
  await buyer(page, 1);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator('[data-item-id]:visible')).toHaveCount(10);
    const table = page.getByRole('table', {
      name: 'Сопоставление товаров заявки с предложением поставщика',
    });
    if (width >= 1024) await expect(table).toBeVisible();
    else await expect(table).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.route('**/api/v1/demo?*', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        detail: { code: 'DATABASE_UNAVAILABLE', message: 'Недоступно' },
      }),
    }),
  );
  await page.getByLabel('Выберите этап').selectOption('shipped');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-item-id]:visible')).toHaveCount(0);
  await expect(button(page)).toHaveCount(0);
  await page.unroute('**/api/v1/demo?*');
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await buyer(page, 6);
});

test('employee keyboard focus continues after each confirmed transition', async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const width = testInfo.project.name === 'mobile' ? 320 : 1440;
  await page.setViewportSize({ width, height: width === 320 ? 700 : 900 });
  await page.goto('/#/employee');
  await page
    .getByRole('button', { name: 'Создать учебную сессию', exact: true })
    .click();
  const panel = page.locator('.employee-panel');
  await expect(
    panel.getByRole('heading', { name: labels[0], exact: true }),
  ).toBeVisible();
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  const primary = (i: number) =>
    panel.getByRole('button', { name: actions[i], exact: true });
  await primary(0).focus();
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/advance')) writes++;
  });
  for (let i = 0; i < 6; i++) {
    await expect(primary(i)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      panel.getByRole('heading', { name: labels[i + 1], exact: true }),
    ).toBeVisible();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await expect(panel.locator('.employee-history li')).toHaveCount(i + 2);
    const next =
      i < 5
        ? primary(i + 1)
        : panel.getByRole('heading', {
            name: 'Этапы учебной сессии завершены',
            exact: true,
          });
    await expect(next).toBeFocused();
    expect(writes).toBe(i + 1);
    await page.keyboard.press('Tab');
    await expect(
      panel.getByRole('button', { name: 'Обновить данные', exact: true }),
    ).toBeFocused();
    if (i < 5) {
      await page.keyboard.press('Shift+Tab');
      await expect(next).toBeFocused();
    }
  }
  await page.reload();
  await expect(
    panel.getByRole('heading', { name: labels[6], exact: true }),
  ).toBeVisible();
  await expect(panel.locator('.employee-history li')).toHaveCount(7);
});
