import { expect, test } from '@playwright/test';

const e2eBaseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

async function authenticate(page: import('@playwright/test').Page) {
  await page.context().addCookies([{ name: 'ep_session', value: 'ci-session', url: e2eBaseUrl }]);
}

test.describe.serial('ExpensePilot real Worker + D1 flows', () => {
  test.beforeEach(async ({ page }) => {
    await authenticate(page);
  });

  test('loads authenticated app and keeps mobile screens aligned', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
    await expect(page.getByText(/Demo mode/i)).toHaveCount(0);

    const assertNoHorizontalOverflow = async () => {
      const overflow = await page.evaluate(() => ({
        viewport: window.innerWidth,
        body: document.body.scrollWidth,
        document: document.documentElement.scrollWidth,
      }));
      expect(overflow.body).toBeLessThanOrEqual(overflow.viewport + 1);
      expect(overflow.document).toBeLessThanOrEqual(overflow.viewport + 1);
    };

    await assertNoHorizontalOverflow();
    const nav = page.getByRole('navigation', { name: 'Main navigation' });

    for (const tab of ['Transactions', 'Review', 'Friends', 'Categories', 'Home']) {
      await nav.getByRole('button', { name: new RegExp(tab, 'i') }).click();
      await assertNoHorizontalOverflow();
    }

    await expect(nav.getByRole('button', { name: 'Add transaction' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sync bank transactions/i })).toBeVisible();
  });

  test('tags a review amount, persists the category, approves it, and never loses it', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    await nav.getByRole('button', { name: /Review/i }).click();
    await expect(page.getByRole('heading', { name: /Review Inbox/i })).toBeVisible();

    const reviewCard = page.locator('.review-card').filter({ hasText: 'CI Browser Shop' });
    await expect(reviewCard).toHaveCount(1);

    const categorySaved = page.waitForResponse(response =>
      response.url().includes('/review/ci-e2e-pending/category') &&
      response.request().method() === 'PATCH' &&
      response.ok(),
    );
    await reviewCard.getByRole('button', { name: /Travel/i }).click();
    await categorySaved;
    await expect(reviewCard.getByRole('button', { name: /Travel/i })).toHaveAttribute('aria-pressed', 'true');

    const subcategorySaved = page.waitForResponse(response =>
      response.url().includes('/review/ci-e2e-pending/category') &&
      response.request().method() === 'PATCH' &&
      response.ok(),
    );
    await reviewCard.getByLabel('Subcategory for CI Browser Shop').selectOption('ci-cab');
    await subcategorySaved;

    const approvalResponse = page.waitForResponse(response =>
      response.url().includes('/review/ci-e2e-pending/approve') &&
      response.request().method() === 'PATCH' &&
      response.ok(),
    );
    await reviewCard.getByRole('button', { name: 'Approve' }).click();
    await approvalResponse;
    await expect(reviewCard).toHaveCount(0);

    const reviewResponse = await page.request.get('/review');
    expect(reviewResponse.ok()).toBeTruthy();
    const review = await reviewResponse.json();
    expect(review.some((tx: { id: string }) => tx.id === 'ci-e2e-pending')).toBeFalsy();

    const transactionsResponse = await page.request.get('/transactions');
    expect(transactionsResponse.ok()).toBeTruthy();
    const transactions = await transactionsResponse.json();
    const approved = transactions.find((tx: { id: string }) => tx.id === 'ci-e2e-pending');
    expect(approved).toBeTruthy();
    expect(approved.reviewStatus).toBe('APPROVED');
    expect(approved.category?.id).toBe('ci-travel');
    expect(approved.subcategory?.id).toBe('ci-cab');

    await nav.getByRole('button', { name: /Transactions/i }).click();
    const approvedCard = page.locator('.transaction-card').filter({ hasText: 'CI Browser Shop' });
    await expect(approvedCard).toContainText('Travel');
    await expect(approvedCard).toContainText('Cab');
    await expect(approvedCard).toContainText('Approved');
  });

  test('monthly spending limit survives a full reload', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Edit limit' }).click();
    await page.getByLabel('Monthly spending limit').fill('65000');
    const saveResponse = page.waitForResponse(response =>
      response.url().endsWith('/settings/monthly-spending-limit') &&
      response.request().method() === 'PATCH' &&
      response.ok(),
    );
    await page.getByRole('button', { name: 'Save' }).click();
    await saveResponse;
    await expect(page.getByText('₹65,000', { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
    await expect(page.getByText('₹65,000', { exact: true })).toBeVisible();

    const dashboardResponse = await page.request.get('/dashboard');
    expect(dashboardResponse.ok()).toBeTruthy();
    const dashboard = await dashboardResponse.json();
    expect(Number(dashboard.budget)).toBe(65000);
  });

  test('creates a category and a manual transaction with the selected account', async ({ page }) => {
    const unique = Date.now().toString();
    const categoryName = `E2E Personal ${unique}`;
    const expenseDescription = `E2E coffee ${unique}`;

    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });

    await nav.getByRole('button', { name: /Categories/i }).click();
    await page.getByRole('button', { name: /Add category/i }).click();
    await page.getByPlaceholder('e.g. Family').fill(categoryName);
    await page.getByPlaceholder('Optional').fill('9000');
    const categoryResponse = page.waitForResponse(response =>
      response.url().endsWith('/categories') &&
      response.request().method() === 'POST' &&
      response.ok(),
    );
    await page.getByRole('button', { name: 'Create category' }).click();
    await categoryResponse;
    await expect(page.getByText(categoryName)).toBeVisible();

    await nav.getByRole('button', { name: 'Add transaction' }).click();
    await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();
    await page.getByLabel('Amount').fill('432');
    await page.getByLabel('Description').fill(expenseDescription);
    await page.getByLabel('Category', { exact: true }).selectOption({ label: `✨ ${categoryName}` });
    await page.getByLabel('Payment account').selectOption('ci-hdfc');

    const transactionResponse = page.waitForResponse(response =>
      response.url().endsWith('/transactions') &&
      response.request().method() === 'POST' &&
      response.ok(),
    );
    await page.getByRole('button', { name: 'Save transaction' }).click();
    await transactionResponse;

    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    const transactionCard = page.locator('.transaction-card').filter({ hasText: expenseDescription });
    await expect(transactionCard).toContainText(categoryName);
    await expect(transactionCard).toContainText('HDFC Test');
    await expect(transactionCard).toContainText('Approved');

    const transactionsResponse = await page.request.get('/transactions');
    expect(transactionsResponse.ok()).toBeTruthy();
    const transactions = await transactionsResponse.json();
    const created = transactions.find((tx: { description: string }) => tx.description === expenseDescription);
    expect(created).toBeTruthy();
    expect(Number(created.amount)).toBe(432);
    expect(created.account?.id).toBe('ci-hdfc');
    expect(created.category?.name).toBe(categoryName);
  });

  test('transaction filters, search, friends, and navigation work end to end', async ({ page }) => {
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Main navigation' });

    await nav.getByRole('button', { name: /Transactions/i }).click();
    const filters = page.getByRole('tablist', { name: 'Transaction filters' });
    await filters.getByRole('tab', { name: 'Income' }).click();
    await expect(page.getByText('CI Employer')).toBeVisible();
    await expect(page.getByText('CI Browser Shop')).toHaveCount(0);
    await filters.getByRole('tab', { name: 'All' }).click();

    await page.getByLabel('Search transactions').fill('CI Salary');
    await expect(page.getByText('CI Employer')).toBeVisible();
    await page.getByLabel('Search transactions').fill('does-not-exist');
    await expect(page.getByRole('heading', { name: 'No transactions found' })).toBeVisible();

    await nav.getByRole('button', { name: /Friends/i }).click();
    await expect(page.getByRole('heading', { name: 'Friends' })).toBeVisible();
    await expect(page.getByText('Shashank')).toBeVisible();

    await nav.getByRole('button', { name: /Home/i }).click();
    await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
  });
});
