import { expect, test } from '@playwright/test';

test('working daily-use flow persists through the real API and database', async ({ page, request }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
  await expect(page.getByText(/Demo mode/i)).toHaveCount(0);

  const nav = page.locator('.bottom-nav');

  // Review tab + real approval
  await nav.getByRole('button', { name: /Review/i }).click();
  await expect(page.getByRole('heading', { name: /Review Inbox/i })).toBeVisible();

  const reviewCards = page.locator('.review-card');
  const reviewCountBefore = await reviewCards.count();
  expect(reviewCountBefore).toBeGreaterThan(0);

  const approvalResponse = page.waitForResponse(
    response => response.url().includes('/review/') && response.request().method() === 'PATCH' && response.ok(),
  );
  await reviewCards.first().getByRole('button', { name: 'Approve' }).click();
  await approvalResponse;
  await expect(reviewCards).toHaveCount(reviewCountBefore - 1);

  // Review filter tabs
  const filters = page.getByRole('tablist', { name: 'Review filters' });
  await filters.getByRole('tab', { name: /Duplicates/i }).click();
  await expect(page.getByText('No duplicates found')).toBeVisible();
  await filters.getByRole('tab', { name: /All/i }).click();

  // Categories tab + real category creation
  await nav.getByRole('button', { name: /Categories/i }).click();
  await expect(page.getByRole('heading', { name: 'Categories' })).toBeVisible();
  await page.getByRole('button', { name: /Add category/i }).click();
  await page.getByPlaceholder('e.g. Family').fill('E2E Personal');
  await page.getByPlaceholder('Optional').fill('9000');

  const categoryResponse = page.waitForResponse(
    response => response.url().endsWith('/categories') && response.request().method() === 'POST' && response.ok(),
  );
  await page.getByRole('button', { name: 'Create category' }).click();
  await categoryResponse;
  await expect(page.getByText('E2E Personal')).toBeVisible();

  // Add tab + all transaction type tabs
  await page.locator('.fab').click();
  await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();

  const typeTabs = page.getByRole('tablist', { name: 'Transaction type' });
  await typeTabs.getByRole('tab', { name: 'Income' }).click();
  await expect(page.getByRole('heading', { name: 'Add income' })).toBeVisible();
  await typeTabs.getByRole('tab', { name: 'Transfer' }).click();
  await expect(page.getByRole('heading', { name: 'Add transfer' })).toBeVisible();
  await typeTabs.getByRole('tab', { name: 'Investment' }).click();
  await expect(page.getByRole('heading', { name: 'Add investment' })).toBeVisible();
  await typeTabs.getByRole('tab', { name: 'Expense' }).click();
  await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();

  // Save a real income transaction to avoid changing friend balances during this test.
  await typeTabs.getByRole('tab', { name: 'Income' }).click();
  await page.getByLabel('Amount').fill('1234');
  await page.getByLabel('Description').fill('E2E income');

  const transactionResponse = page.waitForResponse(
    response => response.url().endsWith('/transactions') && response.request().method() === 'POST' && response.ok(),
  );
  await page.getByRole('button', { name: 'Save transaction' }).click();
  await transactionResponse;
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();

  const transactionsResponse = await request.get('http://127.0.0.1:4000/transactions');
  expect(transactionsResponse.ok()).toBeTruthy();
  const transactions = await transactionsResponse.json();
  expect(transactions.some((tx: { description: string; amount: string | number }) =>
    tx.description === 'E2E income' && Number(tx.amount) === 1234,
  )).toBeTruthy();

  // Friends and Home navigation
  await nav.getByRole('button', { name: /Friends/i }).click();
  await expect(page.getByRole('heading', { name: 'Friends' })).toBeVisible();
  await expect(page.getByText('Shashank')).toBeVisible();

  await nav.getByRole('button', { name: /Home/i }).click();
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
});
