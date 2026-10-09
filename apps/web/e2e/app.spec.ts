import { expect, test } from '@playwright/test';

const e2eBaseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';

test('working daily-use flow persists through the real API and database', async ({ page, request }) => {
  const unique = Date.now().toString();
  const categoryName = `E2E Personal ${unique}`;
  const incomeDescription = `E2E income ${unique}`;

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
  await expect(page.getByText(/Demo mode/i)).toHaveCount(0);

  const nav = page.locator('.bottom-nav');

  await nav.getByRole('button', { name: /Transactions/i }).click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  expect(await page.locator('.transaction-card').count()).toBeGreaterThan(0);

  const transactionFilters = page.getByRole('tablist', { name: 'Transaction filters' });
  await transactionFilters.getByRole('tab', { name: 'Income' }).click();
  await expect(page.getByText('October Salary')).toBeVisible();
  await transactionFilters.getByRole('tab', { name: 'All' }).click();

  await nav.getByRole('button', { name: /Review/i }).click();
  await expect(page.getByRole('heading', { name: /Review Inbox/i })).toBeVisible();
  const reviewCards = page.locator('.review-card');
  const reviewCountBefore = await reviewCards.count();
  expect(reviewCountBefore).toBeGreaterThan(0);
  const approvalResponse = page.waitForResponse(response => response.url().includes('/review/') && response.request().method() === 'PATCH' && response.ok());
  await reviewCards.first().getByRole('button', { name: 'Approve' }).click();
  await approvalResponse;
  await expect(reviewCards).toHaveCount(reviewCountBefore - 1);

  await nav.getByRole('button', { name: /Categories/i }).click();
  await expect(page.getByRole('heading', { name: 'Categories' })).toBeVisible();
  await page.getByRole('button', { name: /Add category/i }).click();
  await page.getByPlaceholder('e.g. Family').fill(categoryName);
  await page.getByPlaceholder('Optional').fill('9000');
  const categoryResponse = page.waitForResponse(response => response.url().endsWith('/categories') && response.request().method() === 'POST' && response.ok());
  await page.getByRole('button', { name: 'Create category' }).click();
  await categoryResponse;
  await expect(page.getByText(categoryName)).toBeVisible();

  await page.getByRole('button', { name: 'Add transaction' }).click();
  await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();
  const typeTabs = page.getByRole('tablist', { name: 'Transaction type' });
  await typeTabs.getByRole('tab', { name: 'Income' }).click();
  await page.getByLabel('Amount').fill('1234');
  await page.getByLabel('Description').fill(incomeDescription);
  const transactionResponse = page.waitForResponse(response => response.url().endsWith('/transactions') && response.request().method() === 'POST' && response.ok());
  await page.getByRole('button', { name: 'Save transaction' }).click();
  await transactionResponse;

  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByText(incomeDescription)).toBeVisible();
  await page.getByLabel('Search transactions').fill(incomeDescription);
  await expect(page.getByText(incomeDescription)).toBeVisible();

  const transactionsResponse = await request.get(new URL('/transactions', e2eBaseUrl).toString());
  expect(transactionsResponse.ok()).toBeTruthy();
  const transactions = await transactionsResponse.json();
  expect(transactions.some((tx: { description: string; amount: string | number }) => tx.description === incomeDescription && Number(tx.amount) === 1234)).toBeTruthy();

  await nav.getByRole('button', { name: /Friends/i }).click();
  await expect(page.getByRole('heading', { name: 'Friends' })).toBeVisible();
  await expect(page.getByText('Shashank')).toBeVisible();

  await nav.getByRole('button', { name: /Home/i }).click();
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
});
