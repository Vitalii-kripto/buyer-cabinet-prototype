import { expect, test, type Page, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
const source = JSON.parse(
  readFileSync(new URL('../../src/data/order.json', import.meta.url), 'utf8'),
) as typeof import('../../src/data/order.json');
import type { Snapshot, Document } from '../../src/api';

const stage = (p: Page, employee = false) =>
  p.locator(employee ? '#employee-stage-title' : '#processing-heading');
const button = (p: Page, name: string) =>
  p.getByRole('button', { name, exact: true });
const rows = (p: Page) => p.locator('[data-item-id]:visible');
const item = (p: Page, id: number) =>
  p.locator(`[data-item-id="${id}"]:visible`);
const dialog = (p: Page) => p.getByRole('dialog');
const rub = (n: number) =>
  (n / 100)
    .toLocaleString('ru-RU', { maximumFractionDigits: 2 })
    .replace(/\s/g, '') + '₽';
const total = async (p: Page, n: number) => {
  await expect(p.locator('.cabinet-total')).toHaveText(
    new RegExp(
      '^' +
        rub(n).replace(/./g, (c) =>
          /[\d]/.test(c)
            ? c + '\\s*'
            : c === '₽'
              ? '\\s*₽'
              : c === '.'
                ? '\\.'
                : c,
        ) +
        '$',
    ),
    { timeout: 8000 },
  );
};
const downloads = (p: Page) => p.locator('.cabinet-download');
const batch = (p: Page, id: string) => p.locator('#employee-batch-' + id);
const identity = (p: Page) =>
  p.evaluate(
    () =>
      JSON.parse(localStorage.getItem('buyer-cabinet-v3-workspace-v3') || '{}')
        .sessionId as string | undefined,
  );
const confirm = async (p: Page, control: Locator, accept = true) => {
  p.once('dialog', (d) => (accept ? d.accept() : d.dismiss()));
  await control.click();
};
async function mutation(
  p: Page,
  control: Locator,
  suffix: string,
  needsConfirm = false,
): Promise<Snapshot> {
  if (needsConfirm) p.once('dialog', (d) => d.accept());
  const [response] = await Promise.all([
    p.waitForResponse(
      (r) =>
        r.url().endsWith(suffix) &&
        ['POST', 'PUT'].includes(r.request().method()),
    ),
    control.click(),
  ]);
  expect(response.status()).toBe(200);
  return (await response.json()) as Snapshot;
}
async function shared(page: Page, employee: Page) {
  await Promise.all([page.goto('/'), employee.goto('/#/employee')]);
  await expect(stage(page)).toHaveText('Подбираем товары');
  await expect(stage(employee, true)).toHaveText('Подбираем товары');
  await expect(rows(page)).toHaveCount(10);
  await expect(rows(employee)).toHaveCount(10);
  await total(page, 13178600);
  await total(employee, 13178600);
  await expect(downloads(page)).toHaveCount(0);
  await expect(downloads(employee)).toHaveCount(0);
  expect(await identity(page)).toBe(await identity(employee));
}
async function selection(
  p: Page,
  id: number,
  target: number,
  main: number,
  remote: number,
) {
  await button(p, 'Распределить позицию ' + id).click();
  await dialog(p)
    .getByLabel('Количество в заявке', { exact: true })
    .fill(String(target));
  if (main && remote) {
    await dialog(p)
      .getByRole('radio', { name: 'Два склада', exact: true })
      .check();
    await dialog(p)
      .getByLabel('Резерв — Основной склад', { exact: true })
      .fill(String(main));
    await dialog(p)
      .getByLabel('Резерв — Удалённый склад', { exact: true })
      .fill(String(remote));
  } else {
    await dialog(p)
      .getByRole('radio', {
        name: main ? 'Основной склад' : 'Удалённый склад',
        exact: true,
      })
      .check();
    await dialog(p)
      .getByLabel('Количество для резерва', { exact: true })
      .fill(String(main + remote));
  }
  const s = await mutation(
    p,
    dialog(p).getByRole('button', { name: 'Зарезервировать', exact: true }),
    '/items/' + id + '/selection',
  );
  await expect(dialog(p)).toBeHidden();
  return s;
}
async function pdf(p: Page, d: Document) {
  const [file] = await Promise.all([
    p.waitForEvent('download'),
    p
      .locator(`[data-document-id="${d.documentId}"]`)
      .getByRole('button', { name: /Скачать счёт/ })
      .click(),
  ]);
  const bytes = await readFile((await file.path())!);
  expect(file.suggestedFilename()).toBe(d.filename);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(d.sha256);
  return bytes;
}
async function status(p: Page, label: string) {
  const start = Date.now();
  await expect(stage(p)).toHaveText(label, { timeout: 8000 });
  console.log('buyer sync ms', label, Date.now() - start);
}
async function layout(p: Page) {
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
  expect(await rows(p).count()).toBe(10);
}
test('warehouse lifecycle, exact source data and two generated PDFs', async ({
  page,
  context,
  browser,
}, info) => {
  test.setTimeout(110000);
  if (info.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 700 });
  const e = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  const errors: string[] = [];
  page.on('pageerror', (x) => errors.push(x.name));
  e.on('pageerror', (x) => errors.push(x.name));
  let creates = 0,
    legacy = 0;
  context.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/v3/sessions' && r.method() === 'POST') creates++;
    if (/^\/api\/v[12]\//.test(path)) legacy++;
  });
  await shared(page, e);
  expect(creates).toBe(1);
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement)
        .getPropertyValue('--color-primary')
        .trim(),
    ),
  ).toBe('#047857');
  for (const p of [page, e]) {
    for (const line of source.items) {
      await expect(item(p, line.id)).toContainText(line.clientName);
      await expect(item(p, line.id)).toContainText(String(line.quantity));
      if (line.supplierName)
        await expect(item(p, line.id)).toContainText(line.supplierName);
      if (line.supplierSku)
        await expect(item(p, line.id)).toContainText(line.supplierSku);
    }
    for (const value of [
      source.payer.name,
      source.payer.inn,
      source.payer.kpp,
      source.payer.address,
      source.payer.email,
    ])
      await expect(
        p
          .getByRole('region', { name: 'Реквизиты плательщика' })
          .getByText(value, { exact: true }),
      ).toBeVisible();
  }
  await expect(page.getByText('На складе', { exact: true })).toHaveCount(0);
  await expect(button(page, 'Распределить позицию 1')).toHaveCount(0);
  await expect(item(page, 10)).toContainText('Предложение пока не подобрано');
  await expect(item(page, 10)).toContainText(
    'На основном складе нет в наличии',
  );
  await expect(item(page, 10)).toContainText('Удалённый склад');
  await expect(item(page, 10)).toContainText('5 раб. дн. после оплаты');
  await expect(item(e, 10).locator('[data-warehouse="main"]')).toContainText(
    'Свободно',
  );
  await Promise.all([page.reload(), e.reload()]);
  await expect(stage(page)).toHaveText('Подбираем товары');
  await expect(stage(e, true)).toHaveText('Подбираем товары');
  expect(creates).toBe(1);
  const isolated = await browser.newContext();
  try {
    const other = await isolated.newPage();
    await other.goto('http://127.0.0.1:4173/');
    await expect(stage(other)).toHaveText('Подбираем товары');
    expect(await identity(other)).not.toBe(await identity(page));
    await total(other, 13178600);
  } finally {
    await isolated.close();
  }
  let s = await mutation(
    e,
    button(e, 'Выставить счёт — Основной склад'),
    '/invoices',
    true,
  );
  const main = s.documents[0];
  expect(main.warehouseId).toBe('main');
  expect(main.lines.length).toBe(9);
  expect(main.totalKopecks).toBe(13178600);
  expect(s.view.reservedQuantity).toBe(102);
  for (const l of main.lines) {
    const original = source.items[l.id - 1];
    expect(l.quantity).toBe(original.quantity);
    expect(l.unitPriceKopecks).toBe(original.unitPriceKopecks);
    expect(l.lineTotalKopecks).toBe(l.quantity * l.unitPriceKopecks);
    expect(l.leadBusinessDays).toBe(1);
  }
  await status(page, 'Счёт выставлен');
  expect(await pdf(page, main)).toEqual(await pdf(e, main));
  const move = async (d: Document, label: string, ask = false) =>
    mutation(
      e,
      batch(e, d.documentId).getByRole('button', { name: label, exact: true }),
      '/invoices/' + d.documentId + '/action',
      ask,
    );
  s = await move(main, 'Подтвердить оплату', true);
  expect(s.documents[0].plannedDate).not.toBeNull();
  await status(page, 'Оплата получена');
  s = await move(main, 'Начать подготовку к отгрузке');
  await status(page, 'Готовим к отгрузке');
  s = await move(main, 'Отметить отгрузку', true);
  expect(s.view.partial).toBe(true);
  expect(s.view.fulfilledPositions).toBe(9);
  expect(s.view.shippedQuantity).toBe(102);
  expect(s.view.items[0].allocations[0]).toMatchObject({
    onHand: 52,
    reserved: 0,
    available: 52,
    shipped: 8,
  });
  await status(page, 'Частично отгружено: 9 из 10');
  s = await selection(e, 10, 4, 0, 4);
  expect(s.view.items[9].allocations[1]).toMatchObject({
    onHand: 30,
    reserved: 4,
    available: 26,
    draft: 4,
  });
  await total(page, 13678600);
  s = await mutation(
    e,
    button(e, 'Выставить счёт — Удалённый склад'),
    '/invoices',
    true,
  );
  const remote = s.documents.find((d) => d.warehouseId === 'remote')!;
  expect(remote.totalKopecks).toBe(500000);
  expect(remote.lines[0]).toMatchObject({
    id: 10,
    quantity: 4,
    unitPriceKopecks: 125000,
    lineTotalKopecks: 500000,
    leadBusinessDays: 5,
  });
  expect(
    s.documents.find((d) => d.documentId === main.documentId)?.sha256,
  ).toBe(main.sha256);
  await expect(downloads(page)).toHaveCount(2, { timeout: 8000 });
  expect(await pdf(page, remote)).toEqual(await pdf(e, remote));
  s = await move(remote, 'Подтвердить оплату', true);
  expect(
    s.documents.find((d) => d.documentId === remote.documentId)?.plannedDate,
  ).not.toBeNull();
  s = await move(remote, 'Начать подготовку к отгрузке');
  s = await move(remote, 'Отметить отгрузку', true);
  expect(s.view).toMatchObject({
    complete: true,
    partial: false,
    fulfilledPositions: 10,
    shippedQuantity: 106,
    shippedKopecks: 13678600,
    reservedQuantity: 0,
  });
  expect(s.view.items[9].allocations[1]).toMatchObject({
    onHand: 26,
    available: 26,
    reserved: 0,
    shipped: 4,
  });
  await status(page, 'Товары отгружены');
  await total(page, 13678600);
  await page.reload();
  await status(page, 'Товары отгружены');
  await expect(downloads(page)).toHaveCount(2);
  for (const w of [320, 390, 768, 1024, 1440]) {
    for (const p of [page, e]) {
      await p.setViewportSize({ width: w, height: 900 });
      await layout(p);
    }
  }
  expect(legacy).toBe(0);
  expect(errors).toEqual([]);
});
test('reserve split, release, validation, cancellation and server reset', async ({
  page,
  context,
}) => {
  test.setTimeout(65000);
  const e = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await shared(page, e);
  let s = await selection(e, 1, 8, 5, 3);
  expect(s.view.selectedKopecks).toBe(13178600);
  expect(s.view.items[0].allocations[0]).toMatchObject({
    reserved: 5,
    available: 55,
  });
  expect(s.view.items[0].allocations[1]).toMatchObject({
    reserved: 3,
    available: 22,
  });
  const revision = s.revision;
  s = await selection(e, 1, 8, 5, 3);
  expect(s.revision).toBe(revision);
  await button(e, 'Распределить позицию 10').click();
  await expect(
    dialog(e).getByRole('radio', { name: 'Основной склад', exact: true }),
  ).toBeDisabled();
  await expect(
    dialog(e).getByRole('radio', { name: 'Удалённый склад', exact: true }),
  ).toBeChecked();
  await dialog(e).getByLabel('Количество в заявке', { exact: true }).fill('40');
  await dialog(e)
    .getByLabel('Количество для резерва', { exact: true })
    .fill('31');
  await dialog(e)
    .getByRole('button', { name: 'Зарезервировать', exact: true })
    .click();
  await expect(dialog(e).getByRole('alert')).toBeVisible();
  await dialog(e).getByRole('button', { name: 'Отмена', exact: true }).click();
  await button(e, 'Распределить позицию 1').click();
  await button(e, 'Снять резерв').click();
  s = await mutation(
    e,
    dialog(e).getByRole('button', {
      name: 'Подтвердить снятие резерва',
      exact: true,
    }),
    '/items/1/selection',
  );
  await expect(dialog(e)).toBeHidden();
  expect(s.view.items[0].reservedQuantity).toBe(0);
  expect(s.view.items[0].allocations[0].available).toBe(60);
  s = await selection(e, 1, 8, 8, 0);
  expect(s.view.reservedQuantity).toBe(102);
  s = await mutation(
    e,
    button(e, 'Выставить счёт — Основной склад'),
    '/invoices',
    true,
  );
  const d = s.documents[0];
  s = await mutation(
    e,
    batch(e, d.documentId).getByRole('button', {
      name: 'Отозвать счёт',
      exact: true,
    }),
    '/invoices/' + d.documentId + '/action',
    true,
  );
  expect(s.view.reservedQuantity).toBe(0);
  expect(s.documents[0].stage).toBe('cancelled');
  await expect(downloads(page)).toHaveCount(0, { timeout: 8000 });
  s = await selection(e, 1, 8, 8, 0);
  expect(s.view.reservedQuantity).toBe(8);
  const old = await identity(e);
  e.once('dialog', (d) => d.accept());
  const [r] = await Promise.all([
    e.waitForResponse(
      (r) => r.url().endsWith('/reset') && r.request().method() === 'POST',
    ),
    button(e, 'Начать обработку заново').click(),
  ]);
  expect(r.status()).toBe(201);
  const fresh = (await r.json()).snapshot as Snapshot;
  expect(fresh.view.reservedQuantity).toBe(0);
  expect(fresh.documents.length).toBe(0);
  await status(page, 'Заявка получена');
  await expect(stage(e, true)).toHaveText('Заявка получена');
  expect(await identity(e)).not.toBe(old);
  expect(await identity(page)).toBe(await identity(e));
  s = await mutation(e, button(e, 'Начать подбор'), '/start');
  expect(s.view.reservedQuantity).toBe(102);
  await status(page, 'Подбираем товары');
  await total(page, 13178600);
});
test('outage recovery and malformed workspace', async ({ page }) => {
  test.setTimeout(45000);
  let writes = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/sessions')) writes++;
  });
  const fail = (r: import('@playwright/test').Route) =>
    r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"detail":{"code":"DATABASE_UNAVAILABLE"}}',
    });
  await page.route('**/api/v3/sessions', fail);
  await page.goto('/');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  expect(writes).toBe(1);
  await page.unroute('**/api/v3/sessions', fail);
  await button(page, 'Повторить').click();
  await expect(stage(page)).toHaveText('Подбираем товары');
  expect(writes).toBe(2);
  await page.route('**/api/v3/sessions/*', fail);
  await expect(page.getByRole('alert')).toContainText(
    'Показаны последние полученные данные',
    { timeout: 10000 },
  );
  await expect(rows(page)).toHaveCount(10);
  await page.unroute('**/api/v3/sessions/*', fail);
  await button(page, 'Повторить').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() =>
    localStorage.setItem('buyer-cabinet-v3-workspace-v3', 'invalid'),
  );
  await page.reload();
  await expect(page.getByRole('alert')).toBeVisible();
  expect(writes).toBe(2);
  await button(page, 'Открыть заявку заново').click();
  await expect(stage(page)).toHaveText('Подбираем товары');
  expect(writes).toBe(3);
});
test('stale selection draft and concurrent reset', async ({
  page,
  context,
}) => {
  test.setTimeout(45000);
  const e = await context.newPage(),
    e2 = await context.newPage();
  await shared(page, e);
  await e2.goto('/#/employee');
  await expect(stage(e2, true)).toHaveText('Подбираем товары');
  await button(e, 'Распределить позицию 1').click();
  await dialog(e)
    .getByLabel('Количество для резерва', { exact: true })
    .fill('7');
  await selection(e2, 2, 32, 31, 0);
  await dialog(e)
    .getByRole('button', { name: 'Зарезервировать', exact: true })
    .click();
  await expect(dialog(e).getByRole('alert').first()).toBeVisible();
  await expect(
    dialog(e).getByLabel('Количество для резерва', { exact: true }),
  ).toHaveValue('7');
  await expect(
    dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
  ).toBeDisabled();
  await dialog(e).getByRole('button', { name: 'Отмена', exact: true }).click();
  await button(e, 'Обновить данные').click();
  await expect(button(e, 'Начать обработку заново')).toBeEnabled();
  let resets = 0;
  context.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/reset')) resets++;
  });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r));
  await context.route('**/api/v3/sessions/*/reset', async (r) => {
    const response = await r.fetch();
    entered();
    await gate;
    await r.fulfill({ response });
  });
  try {
    await confirm(e, button(e, 'Начать обработку заново'));
    await started;
    await confirm(e2, button(e2, 'Начать обработку заново'));
  } finally {
    release();
  }
  await expect(stage(e, true)).toHaveText('Заявка получена');
  await expect(stage(e2, true)).toHaveText('Заявка получена');
  await status(page, 'Заявка получена');
  expect(resets).toBe(1);
  expect(await identity(e2)).toBe(await identity(e));
});

test('buyer quantity stays concise and shows actual quantity differences', async ({
  page,
  context,
}) => {
  test.setTimeout(45000);
  const e = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await shared(page, e);
  const qty = (p: Page, id: number) =>
    item(p, id).locator('.positions-quantities').first();
  await expect(qty(page, 1)).toHaveText('8 шт.');
  await expect(qty(page, 10)).toHaveText('4 шт.');
  await expect(qty(e, 1).locator('dt')).toHaveCount(9);
  await selection(e, 1, 10, 6, 0);
  await expect(qty(page, 1)).toContainText('10 шт.', { timeout: 8000 });
  await expect(qty(page, 1)).toContainText('Запрошено: 8 шт.');
  await expect(qty(page, 1)).toContainText('Подобрано: 6 шт.');
  await expect(qty(page, 1)).not.toContainText('В резерве');
  await expect(qty(page, 1)).not.toContainText('Оплачено');
  await expect(qty(e, 1)).toContainText('В резерве');
  await selection(e, 1, 8, 8, 0);
  await expect(qty(page, 1)).toHaveText('8 шт.', { timeout: 8000 });
});

test('download remains correct when attachment requests are intercepted', async ({
  page,
  context,
}) => {
  test.setTimeout(45000);
  const e = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await shared(page, e);
  const s = await mutation(
    e,
    button(e, 'Выставить счёт — Основной склад'),
    '/invoices',
    true,
  );
  const d = s.documents[0];
  await expect(downloads(page)).toHaveCount(1, { timeout: 8000 });
  let intercepted = 0,
    transported = 0;
  await page.route(
    new RegExp('/invoices/' + d.documentId + '(?:\\?.*)?$'),
    async (route) => {
      const response = await route.fetch();
      const headers = response.headers();
      if (
        headers['content-type']?.startsWith('application/pdf') ||
        headers['content-disposition']
      ) {
        intercepted++;
        await route.abort('failed');
        return;
      }
      transported++;
      await route.fulfill({ response });
    },
  );
  const result = await Promise.allSettled([pdf(page, d)]);
  expect(intercepted).toBe(0);
  expect(transported).toBe(1);
  expect(result[0].status).toBe('fulfilled');
  await expect(page.locator('.cabinet-invoice [role="alert"]')).toHaveCount(0);
  await expect(downloads(page)).toBeEnabled();
});

test('received request reserves directly from chosen warehouse', async ({
  page,
  context,
}, info) => {
  test.setTimeout(45000);
  if (info.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 700 });
  const e = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await shared(page, e);
  e.once('dialog', (d) => d.accept());
  const [r] = await Promise.all([
    e.waitForResponse(
      (r) => r.url().endsWith('/reset') && r.request().method() === 'POST',
    ),
    button(e, 'Начать обработку заново').click(),
  ]);
  expect(r.status()).toBe(201);
  await expect(stage(e, true)).toHaveText('Заявка получена');
  await status(page, 'Заявка получена');
  let starts = 0,
    selections = 0;
  e.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/start')) starts++;
    if (r.method() === 'PUT' && r.url().endsWith('/selection')) selections++;
  });
  await button(e, 'Распределить позицию 10').click();
  await expect(
    dialog(e).getByRole('heading', { name: 'Резервирование товара' }),
  ).toBeVisible();
  await expect(dialog(e).getByRole('checkbox')).toHaveCount(0);
  await expect(
    dialog(e).getByRole('radio', { name: 'Основной склад', exact: true }),
  ).toBeDisabled();
  await expect(
    dialog(e).getByRole('radio', { name: 'Удалённый склад', exact: true }),
  ).toBeChecked();
  await expect(
    dialog(e).getByLabel('Количество для резерва', { exact: true }),
  ).toHaveValue('4');
  await expect(dialog(e)).toContainText('5 раб. дн. после оплаты');
  await expect(dialog(e).locator('.employee-reserve-total')).toContainText(
    /5\s*000\s*₽/,
  );
  expect(
    await dialog(e).evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  let s = await mutation(
    e,
    dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
    '/items/10/selection',
  );
  await expect(dialog(e)).toBeHidden();
  expect(s.revision).toBe(1);
  expect(s.stage).toBe('matching');
  expect(s.view).toMatchObject({
    matched: 1,
    pending: 9,
    reservedQuantity: 4,
    selectedKopecks: 500000,
  });
  expect(s.view.items[9].allocations[1]).toMatchObject({
    onHand: 30,
    reserved: 4,
    available: 26,
  });
  expect(s.view.items.slice(0, 9).every((i) => i.reservedQuantity === 0)).toBe(
    true,
  );
  expect(starts).toBe(0);
  expect(selections).toBe(1);
  await status(page, 'Подбираем товары');
  await total(page, 500000);
  s = await selection(e, 1, 8, 0, 8);
  expect(s.view.items[0].allocations[1]).toMatchObject({
    reserved: 8,
    available: 17,
  });
  expect(s.view.reservedQuantity).toBe(12);
  await total(page, 2130400);
  s = await selection(e, 1, 8, 8, 0);
  expect(s.view.items[0].allocations[1]).toMatchObject({
    reserved: 0,
    available: 25,
  });
  expect(s.view.items[0].allocations[0]).toMatchObject({
    reserved: 8,
    available: 52,
  });
  expect(s.view.reservedQuantity).toBe(12);
  await e.reload();
  await expect(stage(e, true)).toHaveText('Подбираем товары');
  await button(e, 'Распределить позицию 1').click();
  await expect(
    dialog(e).getByRole('radio', { name: 'Основной склад', exact: true }),
  ).toBeChecked();
  await expect(
    dialog(e).getByLabel('Количество для резерва', { exact: true }),
  ).toHaveValue('8');
  await dialog(e).getByRole('button', { name: 'Отмена', exact: true }).click();
  expect(starts).toBe(0);
});

test('role title follows direct navigation and history', async ({
  page,
  context,
}) => {
  await page.goto('/');
  await expect(page.locator('#processing-heading')).toBeVisible();
  await expect(page).toHaveTitle('Кабинет покупателя');
  const e = await context.newPage();
  await e.goto('/#/employee');
  await expect(e.locator('#employee-stage-title')).toBeVisible();
  await expect(e).toHaveTitle('Кабинет сотрудника');
  await page.goto('/#/employee');
  await expect(page).toHaveTitle('Кабинет сотрудника');
  await page.goBack();
  await expect(page).toHaveTitle('Кабинет покупателя');
  await page.goForward();
  await expect(page).toHaveTitle('Кабинет сотрудника');
});
test('status text at 200 percent and compact mobile reservation actions', async ({
  page,
  context,
}) => {
  const e = await context.newPage();
  await shared(page, e);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addStyleTag({ content: 'html{font-size:32px!important}' });
  expect(
    await page
      .locator('.cabinet-next')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  ).toBe(true);
  expect(
    await page
      .locator('.cabinet-next dd')
      .evaluateAll((els) =>
        els.every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
  ).toBe(true);
  await e.setViewportSize({ width: 320, height: 700 });
  await button(e, 'Распределить позицию 10').click();
  const d = dialog(e);
  await expect(
    d.getByRole('radio', { name: 'Удалённый склад', exact: true }),
  ).toBeChecked();
  await expect(
    d.getByText('Выбран: Удалённый склад', { exact: true }),
  ).toBeInViewport();
  await expect(
    d.getByRole('button', { name: 'Зарезервировать', exact: true }),
  ).toBeInViewport();
  expect(await d.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await d.getByLabel('Количество для резерва', { exact: true }).focus();
  await expect(
    d.getByLabel('Количество для резерва', { exact: true }),
  ).toBeFocused();
  await e.keyboard.press('Escape');
  await expect(d).toBeHidden();
  await expect(button(e, 'Распределить позицию 10')).toBeFocused();
});
