import { expect, test } from '@playwright/test';

test('starter renders and reacts to input', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Кабинет покупателя' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Проверить интерактивность' }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Интерактивность подтверждена',
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});
