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
  'Подтвердить оплату',
  'Начать подготовку к отгрузке',
  'Отметить отгрузку',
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

async function naturalCopy(page: Page) {
  const visible = (await page.locator('body').innerText())
    .replaceAll(source.payer.name, '')
    .replaceAll(source.payer.address, '');
  expect(visible).not.toMatch(
    /учебн|демонстрац|\(демо\)|вымышлен|моделиру|прототип|сесси/iu,
  );
}
async function buyer(page: Page, index: number) {
  await expect(page.locator('#processing-heading')).toHaveText(labels[index], {
    timeout: 10000,
  });
  await naturalCopy(page);
  const summary = page.locator('.cabinet-invoice');
  await expect(summary.locator('.cabinet-total')).toHaveText(
    index === 0 ? 'Ещё не рассчитана' : /131\s786\s₽/,
  );
  await expect(summary.getByRole('progressbar')).toHaveAttribute(
    'value',
    index === 0 ? '0' : '9',
  );
  await expect(summary.locator('.cabinet-payment')).toContainText(
    index === 0 ? 'Счёта ещё нет' : index < 4 ? 'Не оплачено' : 'Оплачено',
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
      'Подготовка',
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

const key = 'buyer-cabinet-v3-workspace';
const identity = (page: Page) =>
  page.evaluate(
    (k) => JSON.parse(localStorage.getItem(k)!).sessionId as string,
    key,
  );
const panel = (page: Page) => page.locator('.employee-panel');
const primary = (page: Page, i: number) =>
  panel(page).getByRole('button', { name: actions[i], exact: true });
const reset = (page: Page) =>
  page.getByRole('button', { name: 'Начать обработку заново', exact: true });
async function employee(page: Page, i: number, events: number) {
  await expect(page.locator('#employee-stage-title')).toHaveText(labels[i], {
    timeout: 10000,
  });
  await expect(panel(page)).toHaveAttribute('aria-busy', 'false');
  await expect(panel(page).locator('.employee-history li')).toHaveCount(events);
  await naturalCopy(page);
}
test('shared order, automatic sync, seven stages, keyboard, exact rows and PDF', async ({
  page,
  context,
  browser,
}, testInfo) => {
  test.setTimeout(110000);
  const counts = { create: 0, advance: 0, preview: 0 };
  const errors: string[] = [];
  context.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/v1/sessions' && r.method() === 'POST') counts.create++;
    if (path.endsWith('/advance') && r.method() === 'POST') counts.advance++;
    if (path === '/api/v1/demo' || path.startsWith('/api/v1/demo/'))
      counts.preview++;
  });
  page.on('pageerror', (e) => errors.push(e.message));
  if (testInfo.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 700 });
  const e = await context.newPage();
  e.on('pageerror', (x) => errors.push(x.message));
  await e.setViewportSize(page.viewportSize()!);
  await Promise.all([page.goto('/'), e.goto('/#/employee')]);
  await buyer(page, 1);
  await employee(e, 1, 1);
  expect(counts.create).toBe(1);
  const first = await identity(page);
  expect(await identity(e)).toBe(first);
  expect(
    await page.evaluate(
      (k) => Object.keys(JSON.parse(localStorage.getItem(k)!)).sort(),
      key,
    ),
  ).toEqual(['employeeToken', 'expiresAt', 'readerToken', 'sessionId']);
  await expect(page.getByLabel('Выберите этап')).toHaveCount(0);
  await expect(
    e.getByRole('button', { name: 'Создать учебную сессию' }),
  ).toHaveCount(0);
  await download(page);
  await Promise.all([page.reload(), e.reload()]);
  await buyer(page, 1);
  await employee(e, 1, 1);
  expect(counts.create).toBe(1);
  expect(await identity(page)).toBe(first);
  const [linked] = await Promise.all([
    context.waitForEvent('page'),
    page
      .getByRole('link', { name: 'Кабинет сотрудника (новая вкладка)' })
      .click(),
  ]);
  await employee(linked, 1, 1);
  expect(await identity(linked)).toBe(first);
  expect(counts.create).toBe(1);
  await linked.close();
  const isolated = await browser.newContext();
  try {
    const other = await isolated.newPage();
    await other.goto('http://127.0.0.1:4173/');
    await buyer(other, 1);
    expect(await identity(other)).not.toBe(first);
    e.once('dialog', (d) => d.dismiss());
    await reset(e).click();
    expect(counts.create).toBe(1);
    e.once('dialog', (d) => d.accept());
    await reset(e).click();
    await employee(e, 0, 1);
    await buyer(page, 0);
    expect(counts.create).toBe(2);
    expect(await identity(page)).not.toBe(first);
    expect(await identity(e)).toBe(await identity(page));
    await primary(e, 0).focus();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      await expect(primary(e, i)).toBeFocused();
      expect(await page.evaluate(() => document.visibilityState)).toBe(
        'visible',
      );
      const [response] = await Promise.all([
        e.waitForResponse(
          (r) =>
            r.url().endsWith('/advance') && r.request().method() === 'POST',
        ),
        e.keyboard.press('Enter'),
      ]);
      expect(response.status()).toBe(200);
      const saved = await response.json();
      expect(saved.stage).toBe(stages[i + 1]);
      expect(saved.revision).toBe(i + 1);
      expect(saved.history.map((x: { stage: string }) => x.stage)).toEqual(
        stages.slice(0, i + 2),
      );
      const start = Date.now();
      await expect(page.locator('#processing-heading')).toHaveText(
        labels[i + 1],
        { timeout: 8000 },
      );
      delays.push(Date.now() - start);
      await employee(e, i + 1, i + 2);
      const next =
        i < 5
          ? primary(e, i + 1)
          : panel(e).getByRole('heading', {
              name: 'Обработка позиций счёта завершена',
              exact: true,
            });
      await expect(next).toBeFocused();
      expect(await next.evaluate((el) => el.matches(':focus-visible'))).toBe(
        true,
      );
      await e.keyboard.press('Tab');
      await expect(
        panel(e).getByRole('button', { name: 'Обновить данные', exact: true }),
      ).toBeFocused();
      if (i < 5) {
        await e.keyboard.press('Shift+Tab');
        await expect(next).toBeFocused();
      }
      await buyer(page, i + 1);
      await expect(page.locator('.cabinet-last-change time')).toHaveAttribute(
        'datetime',
        saved.history.at(-1).at,
      );
      expect(counts.advance).toBe(i + 1);
    }
    console.log(
      'buyer sync delays ms',
      testInfo.project.name,
      JSON.stringify(delays),
    );
    await expect(panel(e).locator('.employee-next button:enabled')).toHaveCount(
      0,
    );
    await expect(panel(e).locator('.employee-terminal')).toContainText(
      '9 из 10',
    );
    await page.reload();
    await buyer(page, 6);
    await download(page);
    await other.reload();
    await buyer(other, 1);
    expect(counts.create).toBe(2);
    expect(counts.preview).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await isolated.close();
  }
});
test('responsive buyer and explicit outage recovery without fallback', async ({
  page,
}) => {
  test.setTimeout(60000);
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/sessions')) writes++;
  });
  const unavailable = (route: import('@playwright/test').Route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        detail: { code: 'DATABASE_UNAVAILABLE', message: 'Недоступно' },
      }),
    });
  await page.route('**/api/v1/sessions', unavailable);
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-item-id]:visible')).toHaveCount(0);
  await expect(button(page)).toHaveCount(0);
  expect(writes).toBe(1);
  await page.unroute('**/api/v1/sessions', unavailable);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await buyer(page, 1);
  expect(writes).toBe(2);
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await buyer(page, 1);
    const table = page.getByRole('table', {
      name: 'Сопоставление товаров заявки с предложением поставщика',
    });
    if (width >= 1024) await expect(table).toBeVisible();
    else await expect(table).toHaveCount(0);
  }
  const routePattern = '**/api/v1/sessions/*';
  await page.route(routePattern, unavailable);
  await expect(page.getByRole('alert')).toContainText(
    'Показаны последние полученные данные',
    { timeout: 10000 },
  );
  await expect(button(page)).toBeDisabled();
  await expect(page.locator('[data-item-id]:visible')).toHaveCount(10);
  await page.unroute(routePattern, unavailable);
  await page.getByRole('button', { name: 'Повторить', exact: true }).click();
  await buyer(page, 1);
  expect(writes).toBe(2);
});
test('competing reset creates one record and failed reset preserves identity', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  let creates = 0;
  context.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/sessions')) creates++;
  });
  const e = await context.newPage();
  await Promise.all([page.goto('/#/employee'), e.goto('/#/employee')]);
  await employee(page, 1, 1);
  await employee(e, 1, 1);
  expect(creates).toBe(1);
  const before = await identity(page);
  await context.route('**/api/v1/sessions', (r) =>
    r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        detail: { code: 'DATABASE_UNAVAILABLE', message: 'Недоступно' },
      }),
    }),
  );
  page.once('dialog', (d) => d.accept());
  await reset(page).click();
  await expect(page.getByRole('alert')).toContainText(
    'Предыдущая заявка сохранена',
  );
  expect(await identity(page)).toBe(before);
  expect(await identity(e)).toBe(before);
  expect(creates).toBe(2);
  await context.unroute('**/api/v1/sessions');
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r));
  await context.route('**/api/v1/sessions', async (r) => {
    const response = await r.fetch();
    entered();
    await gate;
    await r.fulfill({ response });
  });
  try {
    page.once('dialog', (d) => d.accept());
    await reset(page).click();
    await started;
    e.once('dialog', (d) => d.accept());
    await reset(e).click();
  } finally {
    release();
  }
  await employee(page, 0, 1);
  await employee(e, 0, 1);
  expect(creates).toBe(3);
  expect(await identity(page)).toBe(await identity(e));
  expect(await identity(page)).not.toBe(before);
  await context.unroute('**/api/v1/sessions');
});
test('malformed workspace requires explicit reopening, no implicit overwrite', async ({
  page,
}) => {
  let creates = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/sessions')) creates++;
  });
  await page.addInitScript((k) => {
    if (location.origin === 'http://127.0.0.1:4173' && !localStorage.getItem(k))
      localStorage.setItem(k, 'invalid');
  }, key);
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(button(page)).toHaveCount(0);
  expect(creates).toBe(0);
  await page
    .getByRole('button', { name: 'Открыть заявку заново', exact: true })
    .click();
  await buyer(page, 1);
  expect(creates).toBe(1);
});
