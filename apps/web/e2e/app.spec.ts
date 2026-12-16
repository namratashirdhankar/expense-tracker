import { expect, test } from '@playwright/test';

const e2eBaseUrl = process.env.E2E_BASE_URL || 'http://127.0.0.1:8787';

async function authenticate(page: import('@playwright/test').Page) {
  await page.context().addCookies([{ name: 'ep_session', value: 'ci-session', url: e2eBaseUrl }]);
}

async function waitForHome(page: import('@playwright/test').Page) {
  await expect(page.getByRole('heading', { name: /Make your money/i })).toBeVisible();
}

async function openTab(page: import('@playwright/test').Page, name:string) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav).toBeVisible();
  await nav.getByRole('button', { name: new RegExp(name, 'i') }).click();
}

async function openAdd(page: import('@playwright/test').Page) {
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav).toBeVisible();
  await nav.getByRole('button', { name: 'Add transaction' }).click();
  await expect(page.getByRole('heading', { name: 'Add expense' })).toBeVisible();
}

test.describe('ExpensePilot real Worker + D1 flows', () => {
  test.beforeEach(async ({ page }) => { await authenticate(page); });

  test('loads authenticated app and keeps all main screens aligned', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await waitForHome(page);
    const assertNoHorizontalOverflow = async () => {
      const overflow = await page.evaluate(() => ({ viewport: window.innerWidth, body: document.body.scrollWidth, document: document.documentElement.scrollWidth }));
      expect(overflow.body).toBeLessThanOrEqual(overflow.viewport + 1);
      expect(overflow.document).toBeLessThanOrEqual(overflow.viewport + 1);
    };
    // The app shell clips horizontal overflow, so also check that no card is wider than the screen.
    const assertCardsFit = async () => {
      const widest = await page.evaluate(() => Math.max(0, ...[...document.querySelectorAll('.review-card, .transaction-card, .friend-list article, .metric')]
        .map(el => el.getBoundingClientRect().right)));
      expect(widest).toBeLessThanOrEqual(360 + 1);
    };
    await assertNoHorizontalOverflow();
    for (const tab of ['Transactions','Review','Friends','Categories','Home']) {
      await openTab(page, tab);
      await assertNoHorizontalOverflow();
      if (tab === 'Review') await expect(page.locator('.review-card').first()).toBeVisible();
      await assertCardsFit();
    }
    // The Home quick-action card is also named "Add transaction"; this asserts the always-present nav FAB.
    await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Add transaction' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Sync bank transactions/i })).toBeVisible();
  });

  test('tags an imported transaction, approves it, and never loses it', async ({ page }, testInfo) => {
    // Every project shares one D1 database, so each project approves its own seeded row
    // (see "Seed authenticated CI scenario" in .github/workflows/ci.yml).
    const project = testInfo.project.name;
    const txId = `ci-e2e-review-${project}`;
    const merchant = `CI Review ${project}`;
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Review');
    const reviewCard = page.locator('.review-card').filter({ has: page.getByText(merchant, { exact: true }) });
    await expect(reviewCard).toHaveCount(1);
    const categorySaved = page.waitForResponse(r => r.url().includes(`/review/${txId}/category`) && r.request().method() === 'PATCH' && r.ok());
    await reviewCard.getByRole('button', { name: /Travel/i }).click();
    await categorySaved;
    const subcategorySaved = page.waitForResponse(r => r.url().includes(`/review/${txId}/category`) && r.request().method() === 'PATCH' && r.ok());
    await reviewCard.getByLabel(`Subcategory for ${merchant}`, { exact: true }).selectOption('ci-cab');
    await subcategorySaved;
    const approvalResponse = page.waitForResponse(r => r.url().includes(`/review/${txId}/approve`) && r.request().method() === 'PATCH' && r.ok());
    await reviewCard.getByRole('button', { name: 'Approve' }).click();
    await approvalResponse;
    await expect(reviewCard).toHaveCount(0);
    const transactions = await (await page.request.get('/transactions')).json();
    const approved = transactions.find((tx: any) => tx.id === txId);
    expect(approved.reviewStatus).toBe('APPROVED');
    expect(approved.category?.id).toBe('ci-travel');
    expect(approved.subcategory?.id).toBe('ci-cab');
  });

  test('learns a merchant rule in Review, applies it to other transactions, pre-fills new ones and deletes it', async ({ page }, testInfo) => {
    // Each project has its own merchant: ci-rule-{a,b,c}-<project> (see "Seed authenticated CI scenario" in ci.yml).
    const project = testInfo.project.name;
    const merchant = `Ruleshop ${project}`;
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Review');
    const card = page.locator('.review-card').filter({ has: page.getByText(merchant, { exact: true }) }).filter({ hasText: '₹411' });
    await expect(card).toHaveCount(1);
    const categorySaved = page.waitForResponse(r => r.url().includes(`/review/ci-rule-a-${project}/category`) && r.request().method() === 'PATCH' && r.ok());
    await card.getByRole('button', { name: /Travel/i }).click();
    await categorySaved;
    const subcategorySaved = page.waitForResponse(r => r.url().includes(`/review/ci-rule-a-${project}/category`) && r.request().method() === 'PATCH' && r.ok());
    await card.getByLabel(`Subcategory for ${merchant}`, { exact: true }).selectOption('ci-cab');
    const ruleId = (await (await subcategorySaved).json()).rule.id;

    const prompt = page.getByRole('dialog', { name: 'Apply merchant rule' });
    await expect(prompt).toContainText(`Apply to 2 other ${merchant} transactions?`);
    await expect(prompt).toContainText('Travel › Cab');
    await expect(prompt).toContainText('1 pending, 1 already approved');
    const applied = page.waitForResponse(r => /\/merchant-rules\/[^/]+\/apply$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST' && r.ok());
    await prompt.getByRole('button', { name: 'Yes, apply' }).click();
    expect((await (await applied).json()).updated).toBe(2);
    await expect(prompt).toHaveCount(0);

    // Undo puts the other two back exactly as they were (seeded Food › Dining, statuses untouched).
    const toast = page.getByRole('status', { name: 'Rule applied' });
    await expect(toast).toContainText(`Updated 2 other ${merchant} transactions.`);
    const undone = page.waitForResponse(r => /\/merchant-rules\/applications\/[^/]+\/undo$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST' && r.ok());
    await toast.getByRole('button', { name: 'Undo' }).click();
    expect(await (await undone).json()).toMatchObject({ ok: true, restored: 2, skipped: 0 });
    await expect(toast).toHaveCount(0);
    await expect(page.locator('.app-status')).toContainText('Undone. Restored 2 transactions.');
    const restored = await (await page.request.get('/transactions')).json();
    for (const [id, status] of [[`ci-rule-b-${project}`, 'PENDING'], [`ci-rule-c-${project}`, 'APPROVED']]) {
      const tx = restored.find((t: any) => t.id === id);
      expect(tx.category?.id).toBe('ci-food');
      expect(tx.subcategory?.id).toBe('ci-dining');
      expect(tx.categorySource ?? null).toBeNull();
      expect(tx.reviewStatus).toBe(status);
    }
    // Re-apply for the rest of the test.
    const reapplied = await page.request.post(`/merchant-rules/${ruleId}/apply`);
    expect((await reapplied.json()).updated).toBe(2);
    const transactions = await (await page.request.get('/transactions')).json();
    for (const [id, status] of [[`ci-rule-b-${project}`, 'PENDING'], [`ci-rule-c-${project}`, 'APPROVED']]) {
      const tx = transactions.find((t: any) => t.id === id);
      expect(tx.category?.id).toBe('ci-travel');
      expect(tx.subcategory?.id).toBe('ci-cab');
      expect(tx.reviewStatus).toBe(status); // applying a rule never approves anything
    }

    // A new transaction from the same merchant, as a raw card narration without a category.
    const createdResponse = await page.request.post('/transactions', { data: {
      amount: 414, description: `Ruleshop refill ${project}`, merchant: `POS 4242 RULESHOP ${project.toUpperCase()} BANGALORE`, type: 'EXPENSE', accountId: 'ci-hdfc',
    } });
    expect(createdResponse.ok()).toBeTruthy();
    const created = await createdResponse.json();
    expect(created.reviewStatus).toBe('PENDING');
    expect(created.categorySource).toBe('rule');
    expect(created.category?.id).toBe('ci-travel');
    expect(created.subcategory?.id).toBe('ci-cab');
    await page.reload();
    await waitForHome(page);
    await openTab(page, 'Review');
    const newCard = page.locator('.review-card').filter({ hasText: '₹414' }).filter({ hasText: new RegExp(`Ruleshop ${project}`, 'i') });
    await expect(newCard).toHaveCount(1);
    await expect(newCard).toContainText('From your rule');
    await expect(newCard.getByRole('button', { name: /Travel/i })).toHaveAttribute('aria-pressed', 'true');

    await openTab(page, 'Categories');
    const rules = page.getByRole('region', { name: 'Merchant rules' });
    const deleteRule = rules.getByRole('button', { name: `Delete rule for ${merchant}`, exact: true });
    await expect(deleteRule).toBeVisible();
    const deleted = page.waitForResponse(r => r.url().includes('/merchant-rules/') && r.request().method() === 'DELETE' && r.ok());
    await deleteRule.click();
    await page.getByRole('alertdialog', { name: `Delete the ${merchant} rule?` }).getByRole('button', { name: 'Delete rule' }).click();
    await deleted;
    await expect(deleteRule).toHaveCount(0);
    const remaining = await (await page.request.get('/merchant-rules')).json();
    expect(remaining.some((rule: any) => rule.merchantName === merchant)).toBe(false);
  });

  test('Add form "Auto (from your rules)" pre-fills from a rule and blocks saving without one', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const merchant = `Autoshop ${project}`;
    // Learn a rule for this project's merchant: Travel › Cab.
    const seed = await (await page.request.post('/transactions', { data: { amount: 77, description: merchant, type: 'EXPENSE', categoryId: 'ci-food', accountId: 'ci-hdfc' } })).json();
    const learned = await (await page.request.patch(`/review/${seed.id}/category`, { data: { categoryId: 'ci-travel', subcategoryId: 'ci-cab' } })).json();
    expect(learned.rule.id).toBeTruthy();

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await waitForHome(page);
    await openAdd(page);
    await expect(page.getByLabel('Category', { exact: true })).toHaveValue('__auto__');
    await page.getByLabel('Amount').fill('78');
    await page.getByLabel('Description').fill(merchant);
    const hint = page.getByTestId('auto-category-hint');
    await expect(hint).toContainText('rule → Travel / Cab');
    const saved = page.waitForResponse(r => r.url().endsWith('/transactions') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Save transaction' }).click();
    const created = await (await saved).json();
    expect(created).toMatchObject({ reviewStatus: 'PENDING', categorySource: 'rule', category: { id: 'ci-travel' }, subcategory: { id: 'ci-cab' } });
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();

    // No rule for this text: Auto refuses to save and asks for a category; nothing is created.
    await openAdd(page);
    const unknown = `Nomatch ${project} ${Date.now()}`;
    await page.getByLabel('Amount').fill('79');
    await page.getByLabel('Description').fill(unknown);
    await expect(page.getByTestId('auto-category-hint')).toContainText('No rule matches this description yet. Pick a category.');
    let posted = false;
    page.on('request', r => { if (r.url().endsWith('/transactions') && r.method() === 'POST') posted = true; });
    await page.getByRole('button', { name: 'Save transaction' }).click();
    await expect(page.getByRole('alert')).toContainText('Pick a category');
    expect(posted).toBe(false);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await page.getByLabel('Category', { exact: true }).selectOption('ci-food');
    const explicit = page.waitForResponse(r => r.url().endsWith('/transactions') && r.request().method() === 'POST' && r.ok());
    await page.getByRole('button', { name: 'Save transaction' }).click();
    expect(await (await explicit).json()).toMatchObject({ reviewStatus: 'APPROVED', category: { id: 'ci-food' } });

    expect((await page.request.delete(`/merchant-rules/${learned.rule.id}`)).ok()).toBeTruthy();
  });

  test('monthly spending limit survives a full reload', async ({ page }) => {
    await page.goto('/');
    await waitForHome(page);
    // No limit is set until the user picks one (no made-up default), so the entry point can be either button.
    await page.getByRole('button', { name: /^(Set a monthly limit|Edit limit)$/ }).first().click();
    await page.getByLabel('Monthly spending limit').fill('65000');
    const saveResponse = page.waitForResponse(r => r.url().endsWith('/settings/monthly-spending-limit') && r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Save' }).click();
    await saveResponse;
    await expect(page.getByText('₹65,000', { exact: true })).toBeVisible();
    await page.reload();
    await waitForHome(page);
    await expect(page.getByText('₹65,000', { exact: true })).toBeVisible();
  });

  test('splits a Review Inbox expense with friends while approving it', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const txId = `ci-e2e-review-split-${project}`;
    const merchant = `CI Split ${project}`;
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Review');
    const card = page.locator('.review-card').filter({ has: page.getByText(merchant, { exact: true }) });
    await expect(card).toHaveCount(1);
    await card.getByLabel(`Split ${merchant} with friends`).check();
    await card.getByLabel(`Split ${merchant} with Shashank`).check();
    await card.getByLabel(`Split ${merchant} with Om`).check();
    await expect(card.getByText('Your share ₹300')).toBeVisible();
    const approved = page.waitForResponse(r => r.url().includes(`/review/${txId}/approve`) && r.request().method() === 'PATCH');
    await card.getByRole('button', { name: 'Approve' }).click();
    expect((await approved).ok()).toBe(true);
    await expect(card).toHaveCount(0);
    const transactions = await (await page.request.get('/transactions')).json();
    const tx = transactions.find((row: any) => row.id === txId);
    expect(tx.reviewStatus).toBe('APPROVED');
    expect(tx.type).toBe('FRIEND_EXPENSE');
    expect(tx.splits).toHaveLength(3);
    expect(tx.splits.find((s: any) => s.isUser).amount).toBe(300);
    // Each friend owes an equal share. (The dashboard total is shared by parallel browser projects, so it isn't compared here.)
    const friendShares = tx.splits.filter((s: any) => !s.isUser).map((s: any) => [s.friendId, s.amount]).sort();
    expect(friendShares).toEqual([['ci-friend', 300], ['ci-friend-2', 300]]);
    // A second split of the same transaction is refused.
    const again = await page.request.patch(`/review/${txId}/approve`, { data: { split: [{ label: 'Me', amount: 900, isUser: true }] }, headers: { origin: new URL(page.url()).origin } });
    expect(again.status()).toBe(409);
  });

  test('removes a junk Review item after confirming', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const txId = `ci-e2e-remove-${project}`;
    const merchant = `CI Remove ${project}`;
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Review');
    const card = page.locator('.review-card').filter({ has: page.getByText(merchant, { exact: true }) });
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: `Remove ${merchant}` }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Remove this transaction?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: `Remove ${merchant}` }).click();
    const deleted = page.waitForResponse(r => r.url().endsWith(`/transactions/${txId}`) && r.request().method() === 'DELETE');
    await page.getByRole('alertdialog', { name: 'Remove this transaction?' }).getByRole('button', { name: 'Remove' }).click();
    expect((await deleted).ok()).toBe(true);
    await expect(card).toHaveCount(0);
    const transactions = await (await page.request.get('/transactions')).json();
    expect(transactions.some((tx: any) => tx.id === txId)).toBe(false);
  });

  test('removes a category after confirming', async ({ page }, testInfo) => {
    const project = testInfo.project.name;
    const name = `CI Remove Cat ${project}`;
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Categories');
    await page.getByRole('button', { name: `Remove category ${name}` }).click();
    const removed = page.waitForResponse(r => r.url().endsWith(`/categories/ci-cat-remove-${project}`) && r.request().method() === 'DELETE');
    await page.getByRole('alertdialog', { name: 'Remove this category?' }).getByRole('button', { name: 'Remove' }).click();
    expect((await removed).ok()).toBe(true);
    await expect(page.getByRole('button', { name: `Remove category ${name}` })).toHaveCount(0);
    const boot = await (await page.request.get('/bootstrap')).json();
    expect(boot.categories.some((c: any) => c.name === name)).toBe(false);
  });

  test('manually adds equal and unequal splits with chosen friends', async ({ page }, testInfo) => {
    const suffix = `${testInfo.project.name}-${Date.now()}`;
    await page.goto('/');
    await waitForHome(page);
    await openAdd(page);
    await page.getByLabel('Amount').fill('900');
    await page.getByLabel('Description').fill(`Equal split ${suffix}`);
    // Expense defaults to "Auto (from your rules)", which needs a matching rule; choose the category explicitly.
    await page.getByLabel('Category', { exact: true }).selectOption('ci-food');
    await page.getByLabel('Split with friends').check();
    await page.getByLabel('Include Shashank').check();
    await page.getByLabel('Include Om').check();
    await expect(page.locator('.split-person')).toHaveCount(3);
    const equalResponse = page.waitForResponse(r => r.url().endsWith('/transactions') && r.request().method() === 'POST' && r.ok());
    const firstSave = page.getByRole('button', { name: 'Save transaction' });
    await expect(firstSave).toBeEnabled();
    await firstSave.click();
    const equalTx = await (await equalResponse).json();
    expect(equalTx.splits).toHaveLength(3);
    expect(equalTx.splits.reduce((sum:number,s:any)=>sum+Number(s.amount),0)).toBe(900);
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();

    await openAdd(page);
    await page.getByLabel('Amount').fill('1000');
    await page.getByLabel('Description').fill(`Unequal split ${suffix}`);
    await page.getByLabel('Category', { exact: true }).selectOption('ci-food');
    await page.getByLabel('Split with friends').check();
    await page.getByLabel('Include Shashank').check();
    await page.getByLabel('Include Priya').check();
    await page.getByRole('button', { name: 'Split unequally' }).click();
    await page.getByLabel('My split amount').fill('250');
    await page.getByLabel('Split amount for Shashank').fill('300');
    await page.getByLabel('Split amount for Priya').fill('450');
    await page.getByLabel('Who paid').selectOption('ci-friend');
    const unequalResponse = page.waitForResponse(r => r.url().endsWith('/transactions') && r.request().method() === 'POST' && r.ok());
    const secondSave = page.getByRole('button', { name: 'Save transaction' });
    await expect(secondSave).toBeEnabled();
    await secondSave.click();
    const unequalTx = await (await unequalResponse).json();
    expect(unequalTx.paidByFriendId).toBe('ci-friend');
    expect(unequalTx.splits.find((s:any)=>s.isUser).amount).toBe(250);
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
  });

  test('creates a proper account-to-account transfer', async ({ page }, testInfo) => {
    const description = `Transfer ${testInfo.project.name} ${Date.now()}`;
    await page.goto('/');
    await waitForHome(page);
    await openAdd(page);
    await page.getByRole('tab', { name: 'Transfer' }).click();
    await expect(page.getByRole('heading', { name: 'Add transfer' })).toBeVisible();
    await page.getByLabel('Amount').fill('5000');
    await page.getByLabel('Description').fill(description);
    await page.getByLabel('From account').selectOption('ci-hdfc');
    await page.getByLabel('To account').selectOption('ci-axis');
    const response = page.waitForResponse(r => r.url().endsWith('/transactions') && r.request().method() === 'POST' && r.ok());
    const save = page.getByRole('button', { name: 'Save transaction' });
    await expect(save).toBeEnabled();
    await save.click();
    const tx = await (await response).json();
    expect(tx.type).toBe('TRANSFER');
    expect(tx.account.id).toBe('ci-hdfc');
    expect(tx.transferAccount.id).toBe('ci-axis');
    await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();
    const card = page.locator('.transaction-card').filter({ hasText: description });
    await expect(card).toContainText('HDFC Test → Axis Test');
    await expect(card).toContainText('↔');
  });

  test('adds a friend contact and creates WhatsApp and SMS payment reminders', async ({ page }, testInfo) => {
    const suffix = `${testInfo.project.name}-${Date.now()}`;
    const friendName = `Reminder Friend ${suffix}`;
    const friendResponse = await page.request.post('/friends', { data: { name: friendName, phone: '+919876543210' } });
    expect(friendResponse.ok()).toBeTruthy();
    const friend = await friendResponse.json();
    const splitResponse = await page.request.post('/transactions', { data: {
      amount: 600, description: `Reminder split ${suffix}`, type: 'EXPENSE', categoryId: 'ci-food', accountId: 'ci-hdfc',
      split: [{ label: 'Me', amount: 300, isUser: true }, { label: friendName, amount: 300, friendId: friend.id, isUser: false }],
    } });
    expect(splitResponse.ok()).toBeTruthy();
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Friends');
    const friendRow = page.locator('.friend-list article').filter({ hasText: friendName });
    await expect(friendRow).toContainText('₹300');
    await expect(friendRow.getByRole('link', { name: new RegExp(`Remind ${friendName} on WhatsApp`) })).toHaveAttribute('href', /wa\.me\/919876543210/);
    await expect(friendRow.getByRole('link', { name: new RegExp(`Remind ${friendName} by SMS`) })).toHaveAttribute('href', /^sms:/);
  });

  test('paginates, searches, sorts and exports all transactions', async ({ page }, testInfo) => {
    const suffix = `${testInfo.project.name}-${Date.now()}`;
    for (let i=0;i<12;i++) {
      const response = await page.request.post('/transactions', { data: { amount: 100+i, description:`Page item ${suffix} ${i}`, type:'EXPENSE', categoryId:'ci-food', accountId:'ci-hdfc' } });
      expect(response.ok()).toBeTruthy();
    }
    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Transactions');
    await expect(page.getByText(/Page 1 of/)).toBeVisible();
    await page.getByLabel('Sort transactions').selectOption('amount-desc');
    await page.getByLabel('Search transactions').fill(`Page item ${suffix} 11`);
    await expect(page.getByText(`Page item ${suffix} 11`)).toBeVisible();
    await page.getByLabel('Search transactions').fill('');
    await expect(page.getByRole('button', { name: 'Next →' })).toBeEnabled();
    await page.getByRole('button', { name: 'Next →' }).click();
    await expect(page.getByText(/Page 2 of/)).toBeVisible();
    const exportResponse = await page.request.get('/transactions/export.csv');
    expect(exportResponse.ok()).toBeTruthy();
    expect(exportResponse.headers()['content-type']).toContain('text/csv');
    const csv = await exportResponse.text();
    expect(csv).toContain(`Page item ${suffix} 11`);
  });

  test('Gmail sync button fails safely when CI has no real Google refresh token', async ({ page }) => {
    await page.goto('/');
    await waitForHome(page);
    await page.getByRole('button', { name: /Sync bank transactions/i }).click();
    await expect(page.locator('.app-status')).toContainText(/Gmail is not connected|Google/i);
    await waitForHome(page);
  });

  test('bottom nav fits on one row on a 360px phone and the assistant opens from the header', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/');
    await waitForHome(page);
    const nav = page.getByRole('navigation', { name: 'Main navigation' });
    const tops = await nav.locator(':scope > button').evaluateAll(buttons => buttons.map(b => Math.round(b.getBoundingClientRect().top + b.getBoundingClientRect().height / 2)));
    expect(tops).toHaveLength(6);
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(20);
    for (const name of [/^Home$/, /^Transactions$/, /^Review/, /^Friends$/, /^Categories$/]) await expect(nav.getByRole('button', { name })).toBeVisible();
    await page.getByRole('button', { name: 'Open AI assistant' }).click();
    await expect(page.getByRole('heading', { name: /Your money/i })).toBeVisible();
    await page.getByRole('button', { name: 'Back to dashboard' }).click();
    await waitForHome(page);
  });

  // CI has no OPENAI_API_KEY, so the Worker answers in deterministic basic mode. Never calls the real model.
  test('assistant drafts a simple expense in basic mode when OpenAI is not configured', async ({ page }) => {
    await page.goto('/');
    await waitForHome(page);
    await page.getByRole('button', { name: 'Open AI assistant' }).click();
    await expect(page.getByText(/assistant isn.t connected yet/).first()).toBeVisible();
    await page.getByLabel('Message the expense assistant').fill('Lunch 250');
    const chatResponse = page.waitForResponse(r => r.url().endsWith('/agent/chat') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Send message' }).click();
    expect((await chatResponse).status()).toBe(200);
    await expect(page.getByText('IN REVIEW', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Message the expense assistant')).toBeEnabled();
  });

  // A chat expense goes to the Review Inbox as pending: it is reviewed later and never approved by the chat.
  test('a chat expense waits in Review until approved', async ({ page }) => {
    await page.goto('/');
    await waitForHome(page);
    await page.getByRole('button', { name: 'Open AI assistant' }).click();
    await page.getByLabel('Message the expense assistant').fill('Lunch 250');
    const chatResponse = page.waitForResponse(r => r.url().endsWith('/agent/chat') && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Send message' }).click();
    const body = await (await chatResponse).json();
    expect(body).toMatchObject({ saved: true, inReview: true, draft: { amount: 250 } });
    await expect(page.getByText('IN REVIEW', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm & save' })).toHaveCount(0);
    const review = (await (await page.request.get('/review')).json()) as { id: string; amount: number }[];
    expect(review.find(item => item.id === body.draft.id)).toMatchObject({ amount: 250 });
  });

  test('assistant API requires a session and a same-origin request', async ({ playwright, baseURL }) => {
    const anonymous = await playwright.request.newContext({ baseURL });
    const unauthenticated = await anonymous.post('/agent/chat', { data: { message: 'Lunch 250' }, headers: { origin: new URL(baseURL!).origin } });
    expect(unauthenticated.status()).toBe(401);
    expect((await unauthenticated.json()).error).toBe('Authentication required');
    await anonymous.dispose();
    const signedIn = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie: 'ep_session=ci-session' } });
    const crossOrigin = await signedIn.post('/agent/chat', { data: { message: 'Lunch 250' }, headers: { origin: 'https://evil.example' } });
    expect(crossOrigin.status()).toBe(403);
    const confirmForeign = await signedIn.post('/agent/confirm', { data: { draftId: 'does-not-exist' }, headers: { origin: new URL(baseURL!).origin } });
    expect(confirmForeign.status()).toBe(404);
    await signedIn.dispose();
  });

  test('settles a friend balance partially with undo, sets a category budget, and exports JSON', async ({ page }, testInfo) => {
    const suffix = `${testInfo.project.name}-${Date.now()}`;
    const friend = await (await page.request.post('/friends', { data: { name: `Settle ${suffix}` } })).json();
    const split = await page.request.post('/transactions', { data: { amount: 1000, description: `Settle dinner ${suffix}`, categoryId: 'ci-food', type: 'EXPENSE',
      split: [{ label: 'Me', amount: 400, isUser: true }, { label: friend.name, amount: 600, friendId: friend.id, isUser: false }] } });
    expect(split.ok()).toBeTruthy();

    await page.goto('/');
    await waitForHome(page);
    await openTab(page, 'Friends');
    await page.getByRole('button', { name: `Settle up with ${friend.name}`, exact: true }).click();
    const form = page.getByRole('form', { name: `Settle up with ${friend.name}` });
    await expect(form.getByLabel('Amount settled')).toHaveValue('600');
    await form.getByLabel('Amount settled').fill('250');
    const posted = page.waitForResponse(r => r.url().endsWith(`/friends/${friend.id}/settlements`) && r.request().method() === 'POST' && r.ok());
    await form.getByRole('button', { name: 'Record settlement' }).click();
    expect((await (await posted).json()).balance).toBe(350);
    const card = page.locator('.friend-list article').filter({ hasText: friend.name });
    await expect(card).toContainText('You are owed ₹350');
    const toast = page.getByRole('status', { name: 'Settlement recorded' });
    await expect(toast).toContainText('Recorded ₹250');
    await toast.getByRole('button', { name: 'Undo' }).click();
    await expect(card).toContainText('You are owed ₹600');

    await openTab(page, 'Categories');
    await page.getByRole('button', { name: /budget for Food$/ }).click();
    await page.getByLabel('Monthly budget for Food').fill('5000');
    const budgetSaved = page.waitForResponse(r => r.url().endsWith('/categories/ci-food/budget') && r.request().method() === 'PATCH' && r.ok());
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await budgetSaved;
    await openTab(page, 'Home');
    await expect(page.getByRole('region', { name: 'Category budgets' }).getByRole('progressbar', { name: 'Food budget used' })).toBeVisible();

    const exported = await page.request.get('/account/export.json');
    expect(exported.headers()['content-disposition']).toContain('expensepilot-export-');
    const data = await exported.json();
    expect(data.friends.some((f: any) => f.id === friend.id && f.balance === 600)).toBe(true);
  });
});
