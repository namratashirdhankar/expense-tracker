const base = process.env.API_BASE_URL || 'http://localhost:4000';

async function request(path, options = {}) {
  const response = await fetch(base + path, {
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`${options.method || 'GET'} ${path} failed: ${response.status} ${body}`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const health = await request('/health');
assert(health.ok === true, 'Health endpoint did not return ok=true');

const bootstrap = await request('/bootstrap');
assert(bootstrap.user?.name, 'Bootstrap user is missing');
assert(Array.isArray(bootstrap.categories) && bootstrap.categories.length > 0, 'Seeded categories are missing');
assert(Array.isArray(bootstrap.friends) && bootstrap.friends.length >= 4, 'Seeded friends are missing');
assert(Array.isArray(bootstrap.accounts) && bootstrap.accounts.length > 0, 'Seeded payment account is missing');
assert(
  bootstrap.friends.reduce((sum, friend) => sum + Number(friend.owed || 0), 0) === 1600,
  'Bootstrap friend balances should total 1600 from seeded split data',
);

const dashboard = await request('/dashboard');
assert(Number(dashboard.income) === 203000, 'Salary total is incorrect');
assert(Number(dashboard.receivable) === 1600, 'Friend receivable should be 1600 for seeded split');
assert(Number(dashboard.payable) === 0, 'Payable must not contain placeholder data');
assert(Number(dashboard.expenses) >= 800, 'Personal expense calculation is incorrect');

let review = await request('/review');
assert(Array.isArray(review) && review.length === 4, 'Expected 4 seeded review transactions');
const reviewId = review[0].id;

await request('/review/' + reviewId + '/approve', { method: 'PATCH' });
review = await request('/review');
assert(review.length === 3, 'Approving a review transaction did not reduce pending count');

const newCategory = await request('/categories', {
  method: 'POST',
  body: JSON.stringify({
    name: 'Smoke Test Category',
    icon: '🧪',
    kind: 'expense',
    monthlyLimit: 5000,
    subcategory: 'Test Subcategory',
  }),
});
assert(newCategory.name === 'Smoke Test Category', 'Category creation failed');
assert(newCategory.subcategories?.length === 1, 'Subcategory creation failed');

const accountId = bootstrap.accounts[0].id;
const friendA = bootstrap.friends[0];
const friendB = bootstrap.friends[1];

const created = await request('/transactions', {
  method: 'POST',
  body: JSON.stringify({
    amount: 1500,
    description: 'Smoke Test Dinner',
    categoryId: newCategory.id,
    subcategoryId: newCategory.subcategories[0].id,
    accountId,
    split: [
      { label: 'Me', amount: 500, isUser: true },
      { label: friendA.name, amount: 500, friendId: friendA.id, isUser: false },
      { label: friendB.name, amount: 500, friendId: friendB.id, isUser: false },
    ],
  }),
});

assert(Number(created.amount) === 1500, 'Transaction creation failed');
assert(created.splits?.length === 3, 'Split creation failed');

const transactions = await request('/transactions');
assert(transactions.some((t) => t.description === 'Smoke Test Dinner'), 'Created transaction is missing from transaction list');

const friends = await request('/friends');
assert(Array.isArray(friends) && friends.length >= 4, 'Friend list endpoint failed');
assert(
  friends.reduce((sum, friend) => sum + Number(friend.owed || 0), 0) === 2600,
  'Friend balances were not updated after creating a split transaction',
);

console.log('ExpensePilot smoke tests passed against ' + base);
