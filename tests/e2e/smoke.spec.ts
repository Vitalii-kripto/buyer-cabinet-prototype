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
  'invoiced',
  'paid',
  'preparing',
  'shipped',
] as const;
const labels = [
  'Заявка получена',
  'Подбираем товары',
  'Счёт выставлен',
  'Оплата получена',
  'Готовим к отгрузке',
  'Товары отгружены',
];
const actions = [
  'Начать подбор',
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
    index === 0 ? 'Счёта ещё нет' : index < 3 ? 'Не оплачено' : 'Оплачено',
  );
  if (index >= 3) {
    await expect(summary.locator('.cabinet-pending')).toContainText(
      'Не включено в счёт: 1',
    );
    await expect(summary.locator('.cabinet-payment')).toContainText(
      /131\s786\s₽/,
    );
  }
  if (index === 5)
    await expect(summary.locator('.cabinet-payment')).toContainText(
      'Отгружено позиций: 9',
    );
  if (index === 4)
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

async function download(
  page: Page,
  invoice = { filename: 'invoice-demo.pdf', sha256: pdfSha },
) {
  await button(page).focus();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('Enter'),
  ]);
  expect(file.suggestedFilename()).toBe(invoice.filename);
  expect(
    createHash('sha256')
      .update(await readFile((await file.path())!))
      .digest('hex'),
  ).toBe(invoice.sha256);
}

const key = 'buyer-cabinet-v3-workspace-v2';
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
  await expect(page.locator('.cabinet-history ol li')).toHaveCount(events);
  await naturalCopy(page);
}
test('shared order, automatic sync, six stages, keyboard, exact rows and PDF', async ({
  page,
  context,
  browser,
}, testInfo) => {
  test.setTimeout(110000);
  const counts = { create: 0, advance: 0, preview: 0 };
  const errors: string[] = [];
  context.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/v2/sessions' && r.method() === 'POST') counts.create++;
    if (path.endsWith('/advance') && r.method() === 'POST') counts.advance++;
    if (path.startsWith('/api/v1/')) counts.preview++;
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
    let issued = { filename: '', sha256: '' };
    for (let i = 0; i < 5; i++) {
      if ([1, 2, 4].includes(i)) e.once('dialog', (d) => d.accept());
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
      if (saved.invoice.status === 'issued') issued = saved.invoice;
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
        i < 4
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
      await expect(next).not.toBeFocused();
      if (i < 4) {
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
    await buyer(page, 5);
    await download(page, issued);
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
  await page.route('**/api/v2/sessions', unavailable);
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('[data-item-id]:visible')).toHaveCount(0);
  await expect(button(page)).toHaveCount(0);
  expect(writes).toBe(1);
  await page.unroute('**/api/v2/sessions', unavailable);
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
  const routePattern = '**/api/v2/sessions/*';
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
  await context.route('**/api/v2/sessions', (r) =>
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
  await context.unroute('**/api/v2/sessions');
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r));
  await context.route('**/api/v2/sessions', async (r) => {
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
  await context.unroute('**/api/v2/sessions');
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

test('employee changes quantity and price, adds and removes goods, issues and reissues PDF', async ({
  page,
  context,
}, testInfo) => {
  test.setTimeout(120000);
  const e = await context.newPage();
  if (testInfo.project.name === 'mobile') {
    await page.setViewportSize({ width: 320, height: 700 });
    await e.setViewportSize({ width: 320, height: 700 });
  }
  const errors: string[] = [];
  page.on('pageerror', (x) => errors.push(x.name));
  e.on('pageerror', (x) => errors.push(x.name));
  const btn = (name: string) => e.getByRole('button', { name, exact: true });
  const dialog = e.getByRole('dialog');
  const save = async () => {
    await dialog
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click();
    await expect(dialog).toBeHidden();
  };
  const total = async (p: Page, kop: number) =>
    await expect(p.locator('.cabinet-total')).toHaveText(rub(kop), {
      timeout: 8000,
    });
  const rows = (p: Page) => p.locator('[data-item-id]:visible');
  await Promise.all([page.goto('/'), e.goto('/#/employee')]);
  await buyer(page, 1);
  await employee(e, 1, 1);
  await expect(rows(e)).toHaveCount(10);
  await download(e);
  await btn('Редактировать позицию 1').click();
  await dialog.getByLabel('Количество', { exact: true }).fill('9');
  await dialog.getByLabel('Цена за единицу, ₽').fill('2039');
  await save();
  await total(e, 13383300);
  await total(page, 13383300);
  await expect(button(page)).toHaveCount(0);
  await expect(button(e)).toHaveCount(0);
  await btn('Добавить товар').click();
  await dialog.getByLabel('Наименование товара').fill('Муфта контрольная');
  await dialog.getByLabel('Количество', { exact: true }).fill('2');
  await dialog.getByLabel('Единица измерения').fill('шт');
  await save();
  await expect(rows(e)).toHaveCount(11);
  await expect(rows(page)).toHaveCount(11, { timeout: 8000 });
  const added = rows(e).filter({ hasText: 'Муфта контрольная' });
  const id = await added.getAttribute('data-item-id');
  expect(id).not.toBeNull();
  await btn('Редактировать позицию ' + id).click();
  await dialog.getByLabel('Предложение подобрано').check();
  await dialog.getByLabel('Товар поставщика').fill('Муфта поставщика');
  await dialog.getByLabel('Артикул').fill('C4-CHECK');
  await dialog.getByLabel('Цена за единицу, ₽').fill('125,50');
  await save();
  await total(page, 13408400);
  await btn('Редактировать позицию ' + id).click();
  await dialog.getByLabel('Предложение подобрано').uncheck();
  await save();
  await total(page, 13383300);
  await btn('Удалить позицию ' + id).click();
  await dialog
    .getByRole('button', { name: 'Удалить позицию', exact: true })
    .click();
  await expect(dialog).toBeHidden();
  await expect(rows(page)).toHaveCount(10, { timeout: 8000 });
  async function act(name: string, suffix: string) {
    e.once('dialog', (d) => d.accept());
    const [r] = await Promise.all([
      e.waitForResponse(
        (x) => x.url().endsWith(suffix) && x.request().method() === 'POST',
      ),
      btn(name).click(),
    ]);
    expect(r.status()).toBe(200);
    return await r.json();
  }
  const first = await act('Выставить счёт', '/advance');
  expect(first.invoice.totalKopecks).toBe(13383300);
  await expect(page.locator('#processing-heading')).toHaveText(labels[2], {
    timeout: 8000,
  });
  await download(e, first.invoice);
  await download(page, first.invoice);
  await expect(btn('Редактировать позицию 1')).toHaveCount(0);
  const revoked = await act('Отозвать счёт', '/invoice/cancel');
  expect(revoked.documents[0].cancelledAt).not.toBeNull();
  await expect(page.locator('#processing-heading')).toHaveText(labels[1], {
    timeout: 8000,
  });
  await expect(button(page)).toHaveCount(0);
  await btn('Редактировать позицию 1').click();
  await dialog.getByLabel('Количество', { exact: true }).fill('10');
  await save();
  await total(page, 13587200);
  const second = await act('Выставить счёт', '/advance');
  expect(second.invoice.totalKopecks).toBe(13587200);
  expect(second.invoice.documentId).not.toBe(first.invoice.documentId);
  expect(second.invoice.sha256).not.toBe(first.invoice.sha256);
  await expect(page.locator('#processing-heading')).toHaveText(labels[2], {
    timeout: 8000,
  });
  await download(page, second.invoice);
  await act('Подтвердить оплату', '/advance');
  await expect(page.locator('#processing-heading')).toHaveText(labels[3], {
    timeout: 8000,
  });
  await expect(btn('Отозвать счёт')).toHaveCount(0);
  await expect(btn('Добавить товар')).toHaveCount(0);
  await expect(btn('Редактировать позицию 1')).toHaveCount(0);
  await page.reload();
  await total(page, 13587200);
  await page.locator('.cabinet-history summary').click();
  await expect(page.getByText('Счёт отозван', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
