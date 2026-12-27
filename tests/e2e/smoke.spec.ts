import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

const source = JSON.parse(
  readFileSync(new URL('../../src/data/order.json', import.meta.url), 'utf8'),
) as typeof import('../../src/data/order.json');

const pdfSha =
  '2ef1a0789df8505bd1e3615409a79b0af3f1978f07ba7931021730a383d8c7fd';
const normalize = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
const rub = (kop: number) =>
  (kop / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';

test('complete buyer scenario, all positions, stages, invoice and reset', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Заявка № 853933' }),
  ).toBeVisible();
  const select = page.getByLabel('Демонстрация этапов');
  await expect(select).toHaveValue('matching');
  const positions = page.getByRole('region', { name: 'Товарные позиции' });
  const summary = page.getByRole('region', { name: 'Предварительная сумма' });
  const payer = page.getByRole('region', { name: 'Реквизиты плательщика' });
  for (const value of [
    source.payer.name,
    source.payer.inn,
    source.payer.kpp,
    source.payer.address,
    source.payer.email,
  ]) {
    await expect(payer.getByText(value, { exact: true })).toBeVisible();
  }
  const stages = [
    'matching',
    'received',
    'offer',
    'invoiced',
    'matching',
  ] as const;
  const stepNumbers = { received: 0, matching: 1, offer: 2, invoiced: 3 };
  for (const stage of stages) {
    await select.selectOption(stage);
    await expect(select).toHaveValue(stage);
    const current = page.locator('[aria-current="step"]');
    await expect(current).toHaveCount(1);
    await expect(current).toContainText(
      [
        'Заявка получена',
        'Подбираем товары',
        'Предложение готово',
        'Счёт выставлен',
      ][stepNumbers[stage]],
    );
    await expect(page.locator('.cabinet-step--done')).toHaveCount(
      stepNumbers[stage],
    );
    await expect(page.locator('.cabinet-step--future')).toHaveCount(
      3 - stepNumbers[stage],
    );
    const received = stage === 'received';
    await expect(summary.getByRole('progressbar')).toHaveAttribute(
      'value',
      received ? '0' : '9',
    );
    await expect(
      summary.getByText(received ? 'Счёта ещё нет' : 'Не оплачено', {
        exact: true,
      }),
    ).toBeVisible();
    if (received) {
      await expect(
        summary.getByText('Ещё не рассчитана', { exact: true }),
      ).toBeVisible();
      await expect(
        summary.getByRole('link', { name: 'Скачать счёт (PDF)' }),
      ).toHaveCount(0);
    } else {
      expect(
        normalize(await summary.locator('.cabinet-total').innerText()),
      ).toBe('131 786 ₽');
      await expect(
        summary.getByText('Не для оплаты', { exact: true }),
      ).toBeVisible();
      await expect(
        summary.getByRole('link', { name: 'Скачать счёт (PDF)' }),
      ).toBeVisible();
    }
    await expect(positions.locator('[data-item-id]:visible')).toHaveCount(10);
    for (const item of source.items) {
      const row = positions.locator(`[data-item-id="${item.id}"]:visible`);
      const text = normalize(await row.innerText());
      expect(text).toContain(item.clientName);
      expect(text).toContain(item.quantity + ' ' + item.unit);
      if (received || item.status === 'pending') {
        expect(text).toContain('Предложение пока не подобрано');
        expect(text).toContain('В подборе');
        expect(text).toContain('Не определён');
        expect(text).not.toContain('₽');
      } else {
        expect(text).toContain(item.supplierName!);
        expect(text).toContain(item.supplierSku!);
        expect(text).toContain(normalize(rub(item.unitPriceKopecks!)));
        expect(text).toContain(normalize(rub(item.lineTotalKopecks!)));
        expect(text).toContain(item.shippingEta!);
      }
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  const link = summary.getByRole('link', { name: 'Скачать счёт (PDF)' });
  await link.focus();
  const downloaded = page.waitForEvent('download');
  await page.keyboard.press('Enter');
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('invoice-demo.pdf');
  const bytes = await readFile((await file.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(pdfSha);
  await select.selectOption('received');
  await page.reload();
  await expect(select).toHaveValue('matching');
  expect(errors).toEqual([]);
});

test('responsive layout at five widths, with only the correct list visible', async ({
  page,
}) => {
  await page.goto('/');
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
    await expect(
      page.getByRole('link', { name: 'Скачать счёт (PDF)' }),
    ).toBeVisible();
  }
});
