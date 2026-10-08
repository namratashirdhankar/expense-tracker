import { expect, test } from '@playwright/test';

test('working daily-use flow persists through the real API and database', async ({ page, request }) => {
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
  await page.getByPlaceholder('e.g. Family').fill('E2E Personal');
  await page.getByPlaceholder('Optional').fill('9000');
  const categoryResponse = page.waitForResponse(response => response.url().endsWith('/categories') && response.request().method() === 'POST' && response.ok());
  await page.getByRole('button', { name: 'Create category' }).click();
  await categoryResponse;
  await expect(page.getByText('E2E Personal')).toBeVisible();

  await page.getByRole('button', { name: 'Add transaction' }).click();
  await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();
  const typeTabs = page.getByRole('tablist', { name: 'Transaction type' });
  await typeTabs.getByRole('tab', { name: 'Income' }).click();
  await page.getByLabel('Amount').fill('1234');
  await page.getByLabel('Description').fill('E2E income');
  const transactionResponse = page.waitForResponse(response => response.url().endsWith('/transactions') && response.request().method() === 'POST' && response.ok());
  await page.getByRole('button', { name: 'Save transaction' }).click();
  await transactionResponse;

  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  await expect(page.getByText('E2E income')).toBeVisible();
  await page.getByLabel('Search transactions').fill('E2E income');
  await expect(page.getByText('E2E income')).toBeVisible();

  const transactionsResponse = await request.get('http://127.0.0.1:4000/transactions');
  expect(transactionsResponse.ok()).toBeTruthy();
  const transactions = await transactionsResponse.json();
  expect(transactions.some((tx: { description: string; amount: string | number }) => tx.description === 'E2E income' && Number(tx.amount) === 1234)).toBeTruthy();

  await nav.getByRole('button', { name: /Friends/i }).click();
  await expect(page.getByRole('heading', { name: 'Friends' })).toBeVisible();
  await expect(page.getByText('Shashank')).toBeVisible();

  await nav.getByRole('button', { name: /Home/i }).click();
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
});
