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
const expandPosition = async (p: Page, id: number) => {
  const row = item(p, id);
  const toggle = row.getByRole('button', {
    name: 'Подробнее о позиции ' + id,
    exact: true,
  });
  await toggle.click();
  await expect(row.locator('.compact-position-detail')).toBeVisible();
};
const collapsePosition = async (p: Page, id: number) => {
  const row = item(p, id);
  await row
    .getByRole('button', { name: 'Свернуть позицию ' + id, exact: true })
    .click();
  await expect(row.locator('.compact-position-detail')).toBeHidden();
};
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
      if (p === e && line.id === 1) {
        await expect(
          item(p, 1).locator('.compact-position-client h3'),
        ).toHaveAttribute('title', line.clientName);
        await expandPosition(p, 1);
        await expect(
          item(p, 1).locator('.compact-position-detail'),
        ).toContainText(line.clientName);
        await collapsePosition(p, 1);
      } else {
        await expect(item(p, line.id)).toContainText(line.clientName);
      }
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
  await expect(item(page, 10)).toContainText('10 рабочих дней после оплаты');
  await expect(item(e, 10).locator('.compact-position-detail')).toBeHidden();
  await expandPosition(e, 10);
  await expect(item(e, 10).locator('[data-warehouse="main"]')).toHaveCount(0);
  const longStock = item(e, 10).locator('[data-warehouse="remote"]');
  await expect(longStock).toBeVisible();
  await expect(
    longStock
      .locator('dl div')
      .filter({ has: e.getByText('Свободно', { exact: true }) })
      .locator('dd'),
  ).toHaveText('30');
  await collapsePosition(e, 10);
  await Promise.all([page.reload(), e.reload()]);
  await expect(stage(page)).toHaveText('Подбираем товары');
  await expect(stage(e, true)).toHaveText('Подбираем товары');
  expect(creates).toBe(1);
  const isolated = await browser.newContext();
  try {
    const other = await isolated.newPage();
    await other.goto(new URL('/', page.url()).href);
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
    expect(l.shippingEta).toBe(original.shippingEta);
    expect(l.leadBusinessDays).toBe(l.id <= 7 ? 3 : 7);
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
  s = await move(main, 'Подтвердить отгрузку', true);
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
    leadBusinessDays: 10,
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
  s = await move(remote, 'Подтвердить отгрузку', true);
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
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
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
  await expect(
    dialog(e).getByText('Заявка изменилась после открытия формы.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(
    dialog(e).getByLabel('Количество для резерва', { exact: true }),
  ).toHaveValue('7');
  await expect(
    dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
  ).toBeDisabled();
  await dialog(e).getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(button(e, 'Обновить данные')).toHaveCount(0);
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
    await page.evaluate(
      (id) =>
        localStorage.setItem(
          'buyer-cabinet-v3-workspace-v3:revision',
          JSON.stringify({ sessionId: id, revision: 999999 }),
        ),
      await identity(page),
    );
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
  const employeeQty = item(e, 1).locator('.compact-position-qty');
  await expect(employeeQty.locator('dt')).toHaveCount(2);
  await expect(employeeQty).toContainText('В резерве');
  await expandPosition(e, 1);
  await expect(
    item(e, 1).locator('.compact-position-detail-qty dt'),
  ).toHaveCount(7);
  await collapsePosition(e, 1);
  await selection(e, 1, 10, 6, 0);
  await expect(qty(page, 1)).toContainText('10 шт.', { timeout: 8000 });
  await expect(qty(page, 1)).toContainText('Запрошено: 8 шт.');
  await expect(qty(page, 1)).toContainText('Подобрано: 6 шт.');
  await expect(qty(page, 1)).not.toContainText('В резерве');
  await expect(qty(page, 1)).not.toContainText('Оплачено');
  await expect(employeeQty).toContainText('В резерве');
  await expect(employeeQty).toContainText('6 шт.');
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
  await expect(dialog(e)).toContainText('10 рабочих дней после оплаты');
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

test('event sync in three tabs: idle zero GET, subsecond peers and native fallback', async ({
  page,
  context,
}) => {
  test.setTimeout(70000);
  // Storage is the primary native transport, including browsers without BroadcastChannel.
  await context.addInitScript(() => {
    Object.defineProperty(window, 'BroadcastChannel', {
      value: undefined,
      configurable: true,
    });
    document.addEventListener('visibilitychange', () => {
      const d = document.documentElement;
      if (d)
        d.dataset.syncVisibility = String(
          Number(d.dataset.syncVisibility ?? 0) + 1,
        );
    });
    window.addEventListener('focus', () => {
      const d = document.documentElement;
      if (d) d.dataset.syncFocus = String(Number(d.dataset.syncFocus ?? 0) + 1);
    });
  });
  const e = await context.newPage(),
    peer = await context.newPage();
  const counts = [0, 0, 0];
  const pages = [page, e, peer];
  pages.forEach((p, i) =>
    p.on('request', (r) => {
      if (
        r.method() === 'GET' &&
        /\/api\/v3\/sessions\/[^/]+$/.test(new URL(r.url()).pathname)
      )
        counts[i]++;
    }),
  );
  await shared(page, e);
  await peer.goto('/#/employee');
  await expect(stage(peer, true)).toHaveText('Подбираем товары');
  await total(peer, 13178600);
  for (const p of pages)
    await expect(button(p, 'Обновить данные')).toHaveCount(0);
  await page.waitForTimeout(250);
  const before = [...counts];
  await page.waitForTimeout(16000);
  expect(counts).toEqual(before);
  console.log(
    'EVENT_IDLE',
    JSON.stringify({ ms: 16000, delta: counts.map((n, i) => n - before[i]) }),
  );
  const life = (p: Page) =>
    p.evaluate(() => ({
      focus: document.documentElement.dataset.syncFocus ?? '0',
      visibility: document.documentElement.dataset.syncVisibility ?? '0',
      visible: document.visibilityState,
    }));
  const waitMoney = (p: Page, n: number) =>
    p.waitForFunction(
      (v) =>
        document
          .querySelector('.cabinet-total')
          ?.textContent?.replace(/\s/g, '') === v,
      rub(n),
      { timeout: 5000 },
    );
  const waitStatus = (p: Page, label: string, emp: boolean) =>
    p.waitForFunction(
      ({ label, emp }) =>
        document.querySelector(
          emp ? '#employee-stage-title' : '#processing-heading',
        )?.textContent === label,
      { label, emp },
      { timeout: 5000 },
    );
  async function measured(
    label: string,
    op: () => Promise<Snapshot>,
    verify: (p: Page, emp: boolean) => Promise<unknown>,
  ) {
    const oldLife = await Promise.all([life(page), life(peer)]),
      oldCount = [...counts];
    let response = 0;
    const observe = (r: import('@playwright/test').Response) => {
      if (
        r.ok() &&
        ['POST', 'PUT'].includes(r.request().method()) &&
        new URL(r.url()).pathname.startsWith('/api/v3/sessions/')
      )
        response = performance.now();
    };
    e.on('response', observe);
    const start = performance.now();
    let s: Snapshot;
    try {
      s = await op();
    } finally {
      e.off('response', observe);
    }
    expect(response).toBeGreaterThan(0);
    const times = await Promise.all(
      [page, peer].map(async (p, i) => {
        await verify(p, i === 1);
        return {
          role: i === 0 ? 'buyer' : 'employee-peer',
          afterResponseMs: Math.round(performance.now() - response),
          totalMs: Math.round(performance.now() - start),
        };
      }),
    );
    expect(
      times.every((t) => t.afterResponseMs < 1000 && t.totalMs < 1000),
    ).toBe(true);
    expect([counts[0] - oldCount[0], counts[2] - oldCount[2]]).toEqual([1, 1]);
    expect(await Promise.all([life(page), life(peer)])).toEqual(oldLife);
    console.log(
      'EVENT_LATENCY',
      JSON.stringify({
        label,
        times,
        peerGET: [counts[0] - oldCount[0], counts[2] - oldCount[2]],
        visible: oldLife.map((x) => x.visible),
      }),
    );
    return s;
  }
  let s = await measured(
    'reserve quantity',
    () => selection(e, 1, 8, 7, 0),
    (p) => waitMoney(p, 12974800),
  );
  await measured(
    'split restore',
    () => selection(e, 1, 8, 5, 3),
    async (p, emp) => {
      await waitMoney(p, 13178600);
      if (emp) {
        await expect(
          item(p, 1).locator('.compact-position-delivery'),
        ).toContainText('Основной склад');
        await expect(
          item(p, 1).locator('.compact-position-delivery'),
        ).toContainText('Удалённый склад');
      }
    },
  );
  // Move all eight back to main before first batch, test one more revision without altering amount.
  s = await measured(
    'main allocation restore',
    () => selection(e, 1, 8, 8, 0),
    (p) =>
      p.waitForFunction(
        () => {
          const row = [...document.querySelectorAll('[data-item-id="1"]')].find(
            (x) => x.getClientRects().length,
          );
          return (
            !!row &&
            (row.querySelector('.positions-delivery-groups')
              ? !row
                  .querySelector('.positions-delivery-groups')
                  ?.textContent?.includes('Удалённый склад')
              : !!row.querySelector('.compact-position-delivery') &&
                row
                  .querySelector('.compact-position-delivery')
                  ?.textContent?.includes('Основной склад') &&
                !row
                  .querySelector('.compact-position-delivery')
                  ?.textContent?.includes('Удалённый склад'))
          );
        },
        undefined,
        { timeout: 5000 },
      ),
  );
  const noopCounts = [...counts];
  const rev = s.revision;
  s = await selection(e, 1, 8, 8, 0);
  expect(s.revision).toBe(rev);
  await page.waitForTimeout(250);
  expect([counts[0], counts[2]]).toEqual([noopCounts[0], noopCounts[2]]);
  const issue = await measured(
    'main invoice',
    () =>
      mutation(
        e,
        button(e, 'Выставить счёт — Основной склад'),
        '/invoices',
        true,
      ),
    (p, emp) => waitStatus(p, 'Счёт выставлен', emp),
  );
  const main = issue.documents[0];
  const act = (d: Document, label: string, confirm = false) =>
    mutation(
      e,
      batch(e, d.documentId).getByRole('button', { name: label, exact: true }),
      '/invoices/' + d.documentId + '/action',
      confirm,
    );
  await measured(
    'main pay',
    () => act(main, 'Подтвердить оплату', true),
    (p, emp) => waitStatus(p, 'Оплата получена', emp),
  );
  await measured(
    'main prepare',
    () => act(main, 'Начать подготовку к отгрузке'),
    (p, emp) => waitStatus(p, 'Готовим к отгрузке', emp),
  );
  await measured(
    'main ship',
    () => act(main, 'Подтвердить отгрузку', true),
    (p, emp) => waitStatus(p, 'Частично отгружено: 9 из 10', emp),
  );
  await measured(
    'remote reserve',
    () => selection(e, 10, 4, 0, 4),
    (p) => waitMoney(p, 13678600),
  );
  s = await measured(
    'remote invoice',
    () =>
      mutation(
        e,
        button(e, 'Выставить счёт — Удалённый склад'),
        '/invoices',
        true,
      ),
    (p) =>
      p.waitForFunction(
        () => document.querySelectorAll('.cabinet-download').length === 2,
        undefined,
        { timeout: 5000 },
      ),
  );
  const remote = s.documents.find((d) => d.warehouseId === 'remote')!;
  await measured(
    'remote pay',
    () => act(remote, 'Подтвердить оплату', true),
    async (p, emp) => {
      if (emp)
        await expect(
          p.locator(
            '[data-document-id="' +
              remote.documentId +
              '"] .employee-part-state',
          ),
        ).toContainText('До ', { timeout: 5000 });
      else
        await expect(
          p.locator('[data-shipment-document="' + remote.documentId + '"]'),
        ).toContainText('Отгрузка до ', { timeout: 5000 });
    },
  );
  await measured(
    'remote prepare',
    () => act(remote, 'Начать подготовку к отгрузке'),
    async (p, emp) => {
      const card = p.locator('[data-document-id="' + remote.documentId + '"]');
      if (emp)
        await expect(card.locator('.employee-part-state strong')).toHaveText(
          'Готовим к отгрузке',
          { timeout: 5000 },
        );
      else
        await expect(
          p.locator(
            '[data-shipment-document="' + remote.documentId + '"] strong',
          ),
        ).toHaveText('Готовим к отгрузке', { timeout: 5000 });
    },
  );
  s = await measured(
    'remote ship',
    () => act(remote, 'Подтвердить отгрузку', true),
    (p, emp) => waitStatus(p, 'Товары отгружены', emp),
  );
  expect(s.view).toMatchObject({
    complete: true,
    fulfilledPositions: 10,
    shippedQuantity: 106,
    shippedKopecks: 13678600,
    reservedQuantity: 0,
  });
  expect(await pdf(page, main)).toEqual(await pdf(peer, main));
  expect(await pdf(page, remote)).toEqual(await pdf(peer, remote));
  const id = await identity(e);
  const key = 'buyer-cabinet-v3-workspace-v3:revision';
  const putHint = (value: string) =>
    e.evaluate(({ key, value }) => localStorage.setItem(key, value), {
      key,
      value,
    });
  const invalidCounts = [...counts];
  for (const value of [
    'malformed',
    JSON.stringify({ sessionId: 'foreign', revision: s.revision + 1 }),
    JSON.stringify({ sessionId: id, revision: s.revision - 1 }),
    JSON.stringify({
      sessionId: id,
      revision: s.revision + 1,
      token: 'not-a-real-token',
    }),
  ])
    await putHint(value);
  await page.waitForTimeout(250);
  expect([counts[0], counts[2]]).toEqual([invalidCounts[0], invalidCounts[2]]);
  const high = JSON.stringify({ sessionId: id, revision: 999999 });
  await putHint(high);
  await expect
    .poll(() => [counts[0], counts[2]])
    .toEqual([invalidCounts[0] + 1, invalidCounts[2] + 1]);
  await page.waitForTimeout(250);
  await putHint('bad');
  await putHint(high);
  await page.waitForTimeout(400);
  expect([counts[0], counts[2]]).toEqual([
    invalidCounts[0] + 1,
    invalidCounts[2] + 1,
  ]);
  await total(page, 13678600);
  await total(peer, 13678600);
  // Real later lower revision still accepted; old false high did not poison queue. Reset creates new identity.
  await confirm(e, button(e, 'Начать обработку заново'));
  await Promise.all([
    status(page, 'Заявка получена'),
    expect(stage(peer, true)).toHaveText('Заявка получена'),
  ]);
  await selection(e, 10, 4, 0, 4);
  await Promise.all([total(page, 500000), total(peer, 500000)]);
});
test('event queue retains concurrent GET/write and cancelled PDF, recovers ambiguous commit', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const e = await context.newPage(),
    peer = await context.newPage();
  await shared(page, e);
  await peer.goto('/#/employee');
  await total(peer, 13178600);
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r));
  let held = false;
  const getPattern = '**/api/v3/sessions/*';
  await page.route(getPattern, async (r) => {
    if (held || r.request().method() !== 'GET') return r.continue();
    held = true;
    const actual = await r.fetch();
    entered();
    await gate;
    await r.fulfill({ response: actual });
  });
  try {
    await selection(e, 1, 8, 7, 0);
    await started;
    await selection(e, 2, 32, 31, 0);
    await total(peer, 12884300);
  } finally {
    release();
  }
  await total(page, 12884300);
  await page.unroute(getPattern);
  // Hold a confirmed write response while another tab discovers its revision and advances.
  let releaseWrite!: () => void, enteredWrite!: () => void;
  const writeGate = new Promise<void>((r) => (releaseWrite = r)),
    writeStarted = new Promise<void>((r) => (enteredWrite = r));
  const selectionPath = '**/api/v3/sessions/*/items/1/selection';
  await peer.route(selectionPath, async (r) => {
    const actual = await r.fetch();
    expect(actual.ok()).toBe(true);
    enteredWrite();
    await writeGate;
    await r.fulfill({ response: actual });
  });
  const pendingWrite = selection(peer, 1, 8, 6, 0);
  try {
    await writeStarted;
    await e.evaluate(() => window.dispatchEvent(new Event('online')));
    await total(e, 12680500);
    await selection(e, 2, 32, 30, 0);
    await total(page, 12590000);
  } finally {
    releaseWrite();
  }
  await pendingWrite;
  await total(peer, 12590000);
  await peer.unroute(selectionPath);
  // Actual write succeeds, response replaced by 503. Explicit readback publishes to both peers.
  let writes = 0;
  await e.route(selectionPath, async (r) => {
    writes++;
    const actual = await r.fetch();
    expect(actual.ok()).toBe(true);
    await r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"detail":{"code":"DOWN"}}',
    });
  });
  await button(e, 'Распределить позицию 1').click();
  await dialog(e)
    .getByLabel('Количество для резерва', { exact: true })
    .fill('5');
  await dialog(e)
    .getByRole('button', { name: 'Зарезервировать', exact: true })
    .click();
  await expect(dialog(e).getByRole('alert').first()).toBeVisible();
  expect(writes).toBe(1);
  await expect(
    dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
  ).toBeDisabled();
  await expect(
    dialog(e).getByLabel('Количество для резерва', { exact: true }),
  ).toHaveValue('5');
  await total(page, 12590000);
  await total(peer, 12590000);
  await e.unroute(selectionPath);
  await dialog(e)
    .getByRole('button', { name: 'Обновить данные', exact: true })
    .click();
  await expect(
    dialog(e).getByText('Заявка изменилась после открытия формы.', {
      exact: false,
    }),
  ).toBeVisible();
  await Promise.all([total(page, 12386200), total(peer, 12386200)]);
  await expect(
    dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
  ).toBeDisabled();
  await dialog(e).getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(button(e, 'Обновить данные')).toHaveCount(0);
  // Hold JSON invoice transport; cancel on employee while buyer download is in-flight.
  const issued = await mutation(
    e,
    button(e, 'Выставить счёт — Основной склад'),
    '/invoices',
    true,
  );
  const d = issued.documents[0];
  await expect(downloads(page)).toHaveCount(1);
  let releasePdf!: () => void, enteredPdf!: () => void;
  const pdfGate = new Promise<void>((r) => (releasePdf = r)),
    pdfStarted = new Promise<void>((r) => (enteredPdf = r));
  let files = 0;
  page.on('download', () => files++);
  const pdfPattern = new RegExp('/invoices/' + d.documentId + '(?:\\?.*)?$');
  await page.route(pdfPattern, async (r) => {
    const actual = await r.fetch();
    expect(actual.ok()).toBe(true);
    enteredPdf();
    await pdfGate;
    try {
      await r.fulfill({ response: actual });
    } catch {
      /* cancelled by current-identity guard */
    }
  });
  try {
    await downloads(page).first().click();
    await pdfStarted;
    await mutation(
      e,
      batch(e, d.documentId).getByRole('button', {
        name: 'Отозвать счёт',
        exact: true,
      }),
      '/invoices/' + d.documentId + '/action',
      true,
    );
    await expect(downloads(peer)).toHaveCount(0);
  } finally {
    releasePdf();
  }
  await expect(downloads(page)).toHaveCount(0);
  expect(files).toBe(0);
  await status(page, 'Подбираем товары');
  await page.unroute(pdfPattern);
});

test('degraded storage event delivery, lifecycle recovery and uncertain reset', async ({
  page,
  context,
}) => {
  test.setTimeout(45000);
  const e = await context.newPage(),
    peer = await context.newPage();
  await shared(page, e);
  await peer.goto('/#/employee');
  await total(peer, 13178600);
  let buyerReads = 0,
    peerReads = 0;
  const isRead = (r: import('@playwright/test').Request) =>
    r.method() === 'GET' &&
    /^\/api\/v3\/sessions\/[^/]+$/.test(new URL(r.url()).pathname);
  page.on('request', (r) => {
    if (isRead(r)) buyerReads++;
  });
  peer.on('request', (r) => {
    if (isRead(r)) peerReads++;
  });
  // Simulate only failure to publish a revision: the existing workspace storage remains available.
  await e.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'buyer-cabinet-v3-workspace-v3:revision')
        throw new DOMException('quota', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await selection(e, 1, 8, 7, 0);
  await expect(
    e.getByText('Не удалось уведомить другие вкладки.', { exact: false }),
  ).toBeVisible();
  await page.waitForTimeout(350);
  expect([buyerReads, peerReads]).toEqual([0, 0]);
  await total(page, 13178600);
  await total(peer, 13178600);
  // Controlled focus event triggers an authoritative read, which propagates the discovered revision.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await Promise.all([total(page, 12974800), total(peer, 12974800)]);
  expect([buyerReads, peerReads]).toEqual([1, 1]);
  // New document removes the injected storage failure; notification-triggered GET itself can fail.
  await e.reload();
  await total(e, 12974800);
  const pattern = '**/api/v3/sessions/*';
  await page.route(pattern, (r) =>
    r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"detail":{"code":"DOWN"}}',
    }),
  );
  await selection(e, 2, 32, 31, 0);
  await expect(page.getByRole('alert')).toContainText(
    'Показаны последние полученные данные',
  );
  await total(page, 12974800);
  await total(peer, 12884300);
  await page.unroute(pattern);
  await button(page, 'Повторить').click();
  await total(page, 12884300);
  await expect(page.getByRole('alert')).toHaveCount(0);
  // Server ends old workspace, but the reset response is lost. No retry of POST, and readback tells peers it ended.
  let resets = 0;
  await e.route('**/api/v3/sessions/*/reset', async (r) => {
    resets++;
    const actual = await r.fetch();
    expect(actual.ok()).toBe(true);
    await r.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"detail":{"code":"DOWN"}}',
    });
  });
  await confirm(e, button(e, 'Начать обработку заново'));
  await expect(e.getByRole('alert')).toContainText(
    'могла быть завершена на сервере',
  );
  await expect(stage(e, true)).toHaveCount(0);
  await e.unroute('**/api/v3/sessions/*/reset');
  await button(e, 'Повторить').click();
  await expect(button(e, 'Открыть заявку заново')).toBeVisible();
  await Promise.all([
    expect(button(page, 'Открыть заявку заново')).toBeVisible(),
    expect(button(peer, 'Открыть заявку заново')).toBeVisible(),
  ]);
  expect(resets).toBe(1);
  const old = await identity(page);
  await button(e, 'Открыть заявку заново').click();
  await Promise.all([
    total(e, 13178600),
    total(page, 13178600),
    total(peer, 13178600),
  ]);
  expect(await identity(e)).not.toBe(old);
  expect(await identity(page)).toBe(await identity(peer));
});

test('three warehouses: source terms, real three invoices and synchronized fulfillment @three', async ({
  page,
  context,
  browser,
}, info) => {
  test.setTimeout(120000);
  if (info.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 700 });
  const e = await context.newPage(),
    peer = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await peer.setViewportSize(page.viewportSize()!);
  const errors: string[] = [];
  for (const p of [page, e, peer])
    p.on('pageerror', (x) => errors.push(x.name));
  const counts = [0, 0, 0];
  for (const [i, p] of [page, e, peer].entries())
    p.on('request', (r) => {
      if (
        r.method() === 'GET' &&
        /\/api\/v3\/sessions\/[^/]+$/.test(new URL(r.url()).pathname)
      )
        counts[i]++;
    });
  await shared(page, e);
  await peer.goto('/#/employee');
  await expect(stage(peer, true)).toHaveText('Подбираем товары');
  const groups = [
    {
      id: 'fast',
      name: 'Основной склад',
      ids: [1, 2, 3, 4, 5, 6, 7],
      amount: 6584400,
      days: 3,
    },
    {
      id: 'regional',
      name: 'Региональный склад',
      ids: [8, 9],
      amount: 6594200,
      days: 7,
    },
    {
      id: 'long',
      name: 'Удалённый склад',
      ids: [10],
      amount: 500000,
      days: 10,
    },
  ] as const;
  await expect(page.locator('[data-warehouse-summary]')).toHaveCount(3);
  await expect(page.locator('#invoice-heading')).toHaveText(
    'Предварительная стоимость',
  );
  await expect(
    page.getByText('Итог может измениться после подбора оставшихся товаров.'),
  ).toBeVisible();
  await expect(page.locator('.cabinet-buyer-next')).toContainText(
    'Ожидайте выставления счёта',
  );
  for (const p of [page, e]) {
    for (const original of source.items) {
      if (p === e && original.id === 1) {
        await expect(
          item(p, 1).locator('.compact-position-client h3'),
        ).toHaveAttribute('title', original.clientName);
        await expandPosition(p, 1);
        await expect(
          item(p, 1).locator('.compact-position-detail'),
        ).toContainText(original.clientName);
        await collapsePosition(p, 1);
      } else {
        await expect(item(p, original.id)).toContainText(original.clientName);
      }
      if (original.supplierName)
        await expect(item(p, original.id)).toContainText(original.supplierName);
      if (original.shippingEta)
        await expect(item(p, original.id)).toContainText(original.shippingEta);
    }
    await expect(item(p, 10)).toContainText('10 рабочих дней после оплаты');
    await layout(p);
  }
  await expect(item(page, 10)).toContainText('Предложение пока не подобрано');
  await expect(item(page, 10).locator('.positions-total:visible')).toHaveText(
    /^(?:Сумма выбранного: )?—$/,
  );
  for (const g of groups.slice(0, 2)) {
    const group = page.locator('[data-warehouse-summary="' + g.id + '"]');
    await expect(group).toContainText('Ожидает счёта');
    await expect(group).toContainText(
      g.id === 'fast'
        ? '2-3 рабочих дня после оплаты'
        : '5-7 рабочих дней после оплаты',
    );
    await expect(group).not.toContainText('₽');
  }
  await expect(page.locator('[data-warehouse-summary="long"]')).toContainText(
    'стоимость уточняется',
  );
  await page.waitForTimeout(250);
  const idle = [...counts];
  await page.waitForTimeout(16000);
  expect(counts).toEqual(idle);
  console.log(
    'C7_IDLE',
    JSON.stringify({ ms: 16000, delta: counts.map((n, i) => n - idle[i]) }),
  );
  const otherContext = await browser.newContext();
  try {
    const other = await otherContext.newPage();
    await other.goto(new URL('/', page.url()).href);
    await total(other, 13178600);
    expect(await identity(other)).not.toBe(await identity(page));
  } finally {
    await otherContext.close();
  }
  const reserve = async (
    p: Page,
    id: number,
    target: number,
    n: number,
    name: string,
  ) => {
    await button(p, 'Распределить позицию ' + id).click();
    const d = dialog(p);
    await expect(d.getByRole('radio')).toHaveCount(3);
    await expect(d.getByRole('radio', { name, exact: true })).toBeChecked();
    for (const g of groups.filter((g) => g.name !== name))
      await expect(
        d.getByRole('radio', { name: g.name, exact: true }),
      ).toBeDisabled();
    await d
      .getByLabel('Количество в заявке', { exact: true })
      .fill(String(target));
    await d
      .getByLabel('Количество для резерва', { exact: true })
      .fill(String(n));
    const s = await mutation(
      p,
      d.getByRole('button', { name: 'Зарезервировать', exact: true }),
      '/items/' + id + '/selection',
    );
    await expect(d).toBeHidden();
    return s;
  };
  const sync = async (
    label: string,
    op: () => Promise<Snapshot>,
    verify: (p: Page, emp: boolean) => Promise<void>,
  ) => {
    const old = [...counts];
    let end = 0;
    const observe = (r: import('@playwright/test').Response) => {
      if (r.ok() && ['POST', 'PUT'].includes(r.request().method()))
        end = performance.now();
    };
    e.on('response', observe);
    let s: Snapshot;
    try {
      s = await op();
    } finally {
      e.off('response', observe);
    }
    expect(end).toBeGreaterThan(0);
    const ms = await Promise.all(
      [page, peer].map(async (p, i) => {
        await verify(p, i === 1);
        return Math.round(performance.now() - end);
      }),
    );
    expect(ms.every((x) => x < 1000)).toBe(true);
    expect([counts[0] - old[0], counts[2] - old[2]]).toEqual([1, 1]);
    console.log('C7_SYNC', JSON.stringify({ label, ms }));
    return s;
  };
  // Reserve first and check the exact total; then independently issue and ship each group.
  let s = await sync(
    'reserve tenth',
    () => reserve(e, 10, 4, 4, 'Удалённый склад'),
    (p) => total(p, 13678600),
  );
  expect(s.warehouses.map((w) => w.id)).toEqual(groups.map((g) => g.id));
  expect(s.view.reservedQuantity).toBe(106);
  const docs: Document[] = [];
  for (const g of groups) {
    s = await sync(
      'issue ' + g.id,
      async () => {
        const separate = e.locator('.employee-separate-issue');
        if (!(await separate.evaluate((el) => (el as HTMLDetailsElement).open)))
          await separate.locator('summary').click();
        return mutation(
          e,
          button(e, 'Выставить счёт — ' + g.name),
          '/invoices',
          true,
        );
      },
      async (p) => {
        await expect(downloads(p)).toHaveCount(docs.length + 1);
      },
    );
    const d = s.documents.find((x) => x.warehouseId === g.id)!;
    expect(d.totalKopecks).toBe(g.amount);
    expect(d.lines.map((l) => l.id)).toEqual([...g.ids]);
    for (const l of d.lines) {
      expect(l.shippingEta).toBe(
        source.items[l.id - 1].shippingEta ?? '10 рабочих дней после оплаты',
      );
      expect(l.leadBusinessDays).toBe(g.days);
      expect(l.lineTotalKopecks).toBe(l.quantity * l.unitPriceKopecks);
    }
    docs.push(d);
    expect(await pdf(page, d)).toEqual(await pdf(e, d));
  }
  const act = (d: Document, label: string, ask = false) =>
    mutation(
      e,
      batch(e, d.documentId).getByRole('button', { name: label, exact: true }),
      '/invoices/' + d.documentId + '/action',
      ask,
    );
  let fulfilled = 0,
    shippedMoney = 0;
  for (const [i, g] of groups.entries()) {
    const d = docs[i];
    s = await act(d, 'Подтвердить оплату', true);
    const paid = s.documents.find((x) => x.documentId === d.documentId)!;
    const date = new Date(paid.paidAt!);
    let left: number = g.days;
    while (left) {
      date.setUTCDate(date.getUTCDate() + 1);
      if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) left--;
    }
    expect(paid.plannedDate).toBe(date.toISOString().slice(0, 10));
    await act(d, 'Начать подготовку к отгрузке');
    fulfilled += g.ids.length;
    shippedMoney += g.amount;
    const label =
      fulfilled === 10
        ? 'Товары отгружены'
        : 'Частично отгружено: ' + fulfilled + ' из 10';
    s = await act(d, 'Подтвердить отгрузку', true);
    await expect(stage(page)).toHaveText(label);
    await expect(stage(peer, true)).toHaveText(label);
    expect(s.view.fulfilledPositions).toBe(fulfilled);
    expect(s.view.shippedKopecks).toBe(shippedMoney);
    if (fulfilled < 10)
      await expect(page.locator('.cabinet-buyer-next')).toContainText(
        'Скачайте учебн',
      );
  }
  expect(s.view).toMatchObject({
    complete: true,
    shippedQuantity: 106,
    shippedKopecks: 13678600,
    reservedQuantity: 0,
  });
  await expect(page.locator('.cabinet-buyer-next')).toContainText(
    'От вас действий не требуется',
  );
  await page.reload();
  await expect(stage(page)).toHaveText('Товары отгружены');
  await expect(downloads(page)).toHaveCount(3);
  for (const width of [320, 390, 768, 1024, 1440])
    for (const p of [page, e]) {
      await p.setViewportSize({ width, height: 900 });
      await layout(p);
    }
  expect(errors).toEqual([]);
  // Reset the completed record, and verify the new profile can start again.
  const old = await identity(e);
  await confirm(e, button(e, 'Начать обработку заново'));
  await expect(stage(page)).toHaveText('Заявка получена');
  expect(await identity(page)).not.toBe(old);
  expect(await identity(page)).toBe(await identity(e));
  s = await mutation(e, button(e, 'Начать подбор'), '/start');
  expect(s.warehouses.map((w) => w.id)).toEqual(groups.map((g) => g.id));
  expect(s.view.reservedQuantity).toBe(102);
  await total(page, 13178600);
});

test('selected invoice: arbitrary rows, one PDF and payment, three independent shipments @three', async ({
  page,
  context,
}, info) => {
  test.setTimeout(120000);
  if (info.project.name === 'mobile')
    await page.setViewportSize({ width: 320, height: 700 });
  const e = await context.newPage(),
    peer = await context.newPage();
  await e.setViewportSize(page.viewportSize()!);
  await peer.setViewportSize(page.viewportSize()!);
  const errors: string[] = [];
  for (const p of [page, e, peer])
    p.on('pageerror', (x) => errors.push(x.message));
  await shared(page, e);
  await peer.goto('/#/employee');
  await expect(stage(peer, true)).toHaveText('Подбираем товары');
  await selection(e, 10, 4, 0, 4);
  await total(page, 13678600);
  const groups = [
    {
      id: 'fast',
      name: 'Основной склад',
      qty: 90,
      amount: 6584400,
      days: 3,
      ids: [1, 2, 3, 4, 5, 6, 7],
    },
    {
      id: 'regional',
      name: 'Региональный склад',
      qty: 12,
      amount: 6594200,
      days: 7,
      ids: [8, 9],
    },
    {
      id: 'long',
      name: 'Удалённый склад',
      qty: 4,
      amount: 500000,
      days: 10,
      ids: [10],
    },
  ] as const;
  const open = async () => {
    await button(e, 'Сформировать счёт').click();
    await expect(dialog(e)).toBeVisible();
    return dialog(e);
  };
  const issue = async () => {
    const s = await mutation(
      e,
      dialog(e).getByRole('button', {
        name: 'Выставить выбранный счёт',
        exact: true,
      }),
      '/invoices/selection',
      true,
    );
    await expect(dialog(e)).toBeHidden();
    return s;
  };
  let d = await open();
  await expect(d.locator('[data-invoice-row] input:checked')).toHaveCount(10);
  await d.getByRole('button', { name: 'Очистить выбор', exact: true }).click();
  await expect(
    d.getByRole('button', { name: 'Выставить выбранный счёт' }),
  ).toBeDisabled();
  for (const [id, name] of [
    [1, 'Основной склад'],
    [8, 'Региональный склад'],
    [10, 'Удалённый склад'],
  ] as const)
    await d
      .getByRole('checkbox', {
        name: 'Позиция ' + id + ' — ' + name,
        exact: true,
      })
      .check();
  let s = await issue();
  const sub = s.documents.at(-1)!;
  expect(sub.warehouseId).toBeNull();
  if (sub.warehouseId !== null) throw Error('selected expected');
  expect(sub.lines.map((l) => l.id)).toEqual([1, 8, 10]);
  expect(sub.parts).toHaveLength(3);
  expect(sub.totalKopecks).toBe(
    sub.lines.reduce((n, l) => n + l.lineTotalKopecks, 0),
  );
  expect(
    s.view.items[1].allocations.find((a) => a.warehouseId === 'fast')?.draft,
  ).toBe(source.items[1].quantity);
  await expect(downloads(page)).toHaveCount(1);
  expect(await pdf(page, sub)).toEqual(await pdf(e, sub));
  s = await mutation(
    e,
    batch(e, sub.documentId).getByRole('button', {
      name: 'Отозвать весь счёт',
      exact: true,
    }),
    '/invoices/' + sub.documentId + '/action',
    true,
  );
  expect(s.documents.find((x) => x.documentId === sub.documentId)?.stage).toBe(
    'cancelled',
  );
  await expect(downloads(page)).toHaveCount(0);
  for (const [id, qty, m, r] of [
    [1, 8, 8, 0],
    [8, 10, 10, 0],
    [10, 4, 0, 4],
  ] as const) {
    if (id === 8) {
      await button(e, 'Распределить позицию 8').click();
      await dialog(e)
        .getByRole('radio', { name: 'Региональный склад', exact: true })
        .check();
      await dialog(e)
        .getByLabel('Количество для резерва', { exact: true })
        .fill(String(source.items[7].quantity));
      await mutation(
        e,
        dialog(e).getByRole('button', { name: 'Зарезервировать', exact: true }),
        '/items/8/selection',
      );
      await expect(dialog(e)).toBeHidden();
    } else await selection(e, id, qty, m, r);
  }
  await total(page, 13678600);
  d = await open();
  await expect(d.locator('[data-invoice-row] input:checked')).toHaveCount(10);
  s = await issue();
  const doc = s.documents.at(-1)!;
  if (doc.warehouseId !== null) throw Error('selected expected');
  expect(doc.totalKopecks).toBe(13678600);
  expect(doc.lines).toHaveLength(10);
  expect(doc.parts.map((p) => p.warehouseId)).toEqual(groups.map((g) => g.id));
  for (const g of groups) {
    const p = doc.parts.find((p) => p.warehouseId === g.id)!;
    expect(p.totalKopecks).toBe(g.amount);
    expect(
      doc.lines.filter((l) => l.warehouseId === g.id).map((l) => l.id),
    ).toEqual([...g.ids]);
  }
  for (const l of doc.lines) {
    expect(l.shippingEta).toBe(
      source.items[l.id - 1].shippingEta ?? '10 рабочих дней после оплаты',
    );
    expect(l.lineTotalKopecks).toBe(l.quantity * l.unitPriceKopecks);
  }
  await expect(downloads(page)).toHaveCount(1);
  await expect(downloads(e)).toHaveCount(1);
  for (const p of [page]) {
    const overview = p.locator('.cabinet-warehouse-overview');
    await expect(overview.locator('[data-warehouse-summary]')).toHaveCount(3);
    await expect(overview.locator('a, [data-document-id]')).toHaveCount(0);
    for (const g of groups) {
      const w = overview.locator('[data-warehouse-summary="' + g.id + '"]');
      await expect(w).toContainText('Ожидает оплаты');
      await expect(
        w.locator('[data-shipment-document="' + doc.documentId + '"]'),
      ).toHaveCount(1);
      await expect(w).not.toContainText('₽');
    }
    const current = p.locator('.cabinet-current-invoices');
    await expect(current.locator('[data-document-id]')).toHaveCount(1);
    const card = current.locator('[data-document-id="' + doc.documentId + '"]');
    await expect(card.locator('.cabinet-document-title')).toContainText(
      '853933-002',
    );
    await expect(card.locator('.cabinet-document-title')).not.toContainText(
      doc.number,
    );
    const official = card.locator('.cabinet-official-number');
    await expect(official.locator('p').first()).toBeHidden();
    await official.locator('summary').click();
    await expect(official.locator('p').first()).toHaveText(doc.number);
    await official.locator('summary').click();
    const history = p.locator('.cabinet-cancelled-invoices');
    await expect(history.locator('summary').first()).toHaveText(
      'История отозванных счетов (1)',
    );
    await expect(
      history.locator('[data-document-id="' + sub.documentId + '"]'),
    ).toBeHidden();
    await history.locator('summary').first().click();
    await expect(
      history.locator('[data-document-id="' + sub.documentId + '"]'),
    ).toContainText('853933-001');
    await expect(history.locator('.cabinet-download')).toHaveCount(0);
    await history.locator('summary').first().click();
    await expect(
      p.locator(
        '.cabinet-batch-steps, .cabinet-combined-part, .cabinet-payment',
      ),
    ).toHaveCount(0);
    await expect(current.locator('[data-shipment-document]')).toHaveCount(0);
    await expect(p.locator('.buyer-financial-grid')).toContainText('136 786');
    await expect(p.locator('.buyer-compact-counts')).toContainText(
      '10 из 10 позиций',
    );
  }
  await expect(batch(e, sub.documentId)).toHaveCount(0);
  await expect(
    e.locator(
      '.cabinet-warehouse-overview, .cabinet-current-invoices, .cabinet-combined-part',
    ),
  ).toHaveCount(0);
  await expect(e.locator('.employee-documents [data-document-id]')).toHaveCount(
    1,
  );
  await expect(e.locator('.employee-issue-tools')).toHaveCount(0);
  const operation = batch(e, doc.documentId);
  await expect(operation.locator('.employee-invoice-head h3')).toContainText(
    '853933-002',
  );
  await expect(operation.locator('.employee-invoice-head')).not.toContainText(
    doc.number,
  );
  await expect(operation.locator('.employee-part-row')).toHaveCount(3);
  await expect(
    operation.locator('.employee-invoice-detail .employee-batch-steps:visible'),
  ).toHaveCount(0);
  await operation.locator('.employee-invoice-detail > summary').click();
  await expect(operation.locator('.employee-invoice-detail')).toContainText(
    doc.number,
  );
  await expect(
    operation.locator('.employee-invoice-detail .employee-batch-steps:visible'),
  ).toHaveCount(3);
  await operation.locator('.employee-invoice-detail > summary').click();
  await expect(e.locator('.cabinet-cancelled-invoices article')).toBeHidden();
  await expect(
    e.locator('.cabinet-cancelled-invoices .cabinet-download'),
  ).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Перейти к неоплаченным счетам' })
    .getByRole('link')
    .click();
  await expect(page.locator('#invoice-' + doc.documentId)).toBeFocused();
  const initialPdf = await pdf(page, doc);
  expect(initialPdf).toEqual(await pdf(e, doc));
  const parent = batch(e, doc.documentId);
  await expect(
    parent.getByRole('button', {
      name: 'Подтвердить оплату всего счёта',
      exact: true,
    }),
  ).toHaveCount(1);
  s = await mutation(
    e,
    parent.getByRole('button', {
      name: 'Подтвердить оплату всего счёта',
      exact: true,
    }),
    '/invoices/' + doc.documentId + '/action',
    true,
  );
  const paid = s.documents.find((x) => x.documentId === doc.documentId)!;
  if (paid.warehouseId !== null) throw Error('selected expected');
  expect(s.view.paidKopecks).toBe(13678600);
  expect(
    paid.parts.every((p) => p.stage === 'paid' && p.paidAt === paid.paidAt),
  ).toBe(true);
  for (const g of groups) {
    const date = new Date(paid.paidAt!);
    let left: number = g.days;
    while (left) {
      date.setUTCDate(date.getUTCDate() + 1);
      if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) left--;
    }
    expect(paid.parts.find((p) => p.warehouseId === g.id)?.plannedDate).toBe(
      date.toISOString().slice(0, 10),
    );
  }
  let done = 0,
    shipped = 0;
  for (const g of groups) {
    const part = e.locator('#employee-batch-' + doc.documentId + '-' + g.id);
    await mutation(
      e,
      part.getByRole('button', {
        name: 'Начать подготовку к отгрузке',
        exact: true,
      }),
      '/invoices/' + doc.documentId + '/action',
    );
    s = await mutation(
      e,
      part.getByRole('button', { name: 'Подтвердить отгрузку', exact: true }),
      '/invoices/' + doc.documentId + '/action',
      true,
    );
    done += g.ids.length;
    shipped += g.amount;
    expect(s.view.fulfilledPositions).toBe(done);
    expect(s.view.shippedKopecks).toBe(shipped);
    await expect(
      page.locator(
        '[data-warehouse-summary="' +
          g.id +
          '"] [data-shipment-document="' +
          doc.documentId +
          '"] strong',
      ),
    ).toHaveText('Товары отгружены');
    await expect(part.locator('.employee-part-state strong')).toHaveText(
      'Партия отгружена',
    );
    for (const id of g.ids)
      await expect(item(e, id).locator('.employee-item-shipped')).toHaveText(
        'Товар отгружен',
      );
    await expect(e.locator('.employee-item-shipped')).toHaveCount(done);
    await expect(page.locator('.buyer-item-shipped:visible')).toHaveCount(done);
    for (const id of g.ids)
      await expect(item(page, id).locator('.buyer-item-shipped')).toHaveText(
        'Товар отгружен',
      );

    expect(
      s.documents.find((x) => x.documentId === doc.documentId)?.stage,
    ).toBe(done === 10 ? 'shipped' : 'partially_shipped');
    await expect(stage(page)).toHaveText(
      done === 10
        ? 'Товары отгружены'
        : 'Частично отгружено: ' + done + ' из 10',
    );
    await expect(stage(peer, true)).toHaveText(
      done === 10
        ? 'Товары отгружены'
        : 'Частично отгружено: ' + done + ' из 10',
    );
    await expect(downloads(page)).toHaveCount(1);
  }
  expect(s.view).toMatchObject({
    complete: true,
    shippedQuantity: 106,
    shippedKopecks: 13678600,
    reservedQuantity: 0,
  });
  expect(await pdf(page, doc)).toEqual(initialPdf);
  await page.reload();
  await expect(stage(page)).toHaveText('Товары отгружены');
  for (const w of [320, 390, 1440])
    for (const p of [page, e]) {
      await p.setViewportSize({ width: w, height: 900 });
      await layout(p);
    }
  expect(errors).toEqual([]);
});

test('compact employee rows: height, independent disclosure and exact regional stock @three', async ({
  page,
  context,
}, info) => {
  const e = await context.newPage();
  await e.setViewportSize(
    info.project.name === 'mobile'
      ? { width: 320, height: 700 }
      : { width: 1440, height: 900 },
  );
  await shared(page, e);
  await expect(e.locator('.compact-position')).toHaveCount(10);
  await expect(e.locator('.compact-position-detail:visible')).toHaveCount(0);
  await expect(e.locator('.compact-position [data-warehouse]')).toHaveCount(0);
  const sizes = await e
    .locator('.compact-position')
    .evaluateAll((xs) => xs.map((x) => x.getBoundingClientRect().height));
  if (info.project.name === 'desktop')
    expect(sizes.every((h) => h >= 100 && h <= 130)).toBe(true);
  const row = item(e, 9);
  await expect(row.locator('.compact-position-delivery')).toContainText(
    'Региональный склад',
  );
  await expect(row.locator('.compact-position-summary')).toContainText(
    '17 242',
  );
  const toggle = row.getByRole('button', {
    name: 'Подробнее о позиции 9',
    exact: true,
  });
  await toggle.focus();
  await toggle.press('Enter');
  await expect(row.locator('.compact-position-detail')).toBeVisible();
  await expect(row.locator('[data-warehouse]')).toHaveCount(1);
  const details = row.locator('[data-warehouse="regional"]');
  for (const [label, value] of [
    ['На складе', '25'],
    ['Зарезервировано', '2'],
    ['Свободно', '23'],
    ['До счёта', '2'],
    ['По счетам', '0'],
    ['Отгружено', '0'],
  ]) {
    await expect(
      details
        .locator('dl div')
        .filter({ has: e.getByText(label, { exact: true }) })
        .locator('dd'),
    ).toHaveText(value);
  }
  await expandPosition(e, 10);
  await expect(row.locator('.compact-position-detail')).toBeVisible();
  await expect(item(e, 10).locator('[data-warehouse]')).toHaveCount(1);
  await collapsePosition(e, 10);
  await expect(row.locator('.compact-position-detail')).toBeVisible();
  await collapsePosition(e, 9);
  for (const width of [1440, 768, 390, 320]) {
    await e.setViewportSize({ width, height: 900 });
    await layout(e);
    expect(
      await e
        .locator('.compact-position-actions button')
        .evaluateAll((xs) =>
          xs.every((x) => x.getBoundingClientRect().height >= 44),
        ),
    ).toBe(true);
  }
  await expect(page.locator('.compact-position')).toHaveCount(0);
});
