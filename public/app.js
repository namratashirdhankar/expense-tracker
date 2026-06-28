let user = JSON.parse(localStorage.getItem('expense-user') || 'null');
let state = { categories: [], tags: [], sources: [], expenses: [], categoryAnalysis: [] };

const $ = (selector) => document.querySelector(selector);
const request = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(user ? { 'x-user-id': user.id } : {}),
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error((await response.json()).error || 'Request failed');
  return response.json();
};

const money = (value) => value == null ? '-' : Number(value).toFixed(2);
const option = (value, label) => `<option value="${value}">${label}</option>`;
const categoryName = (id) => state.categories.find((category) => category.id === id)?.name || '';
const tagName = (id) => state.tags.find((tag) => tag.id === id)?.name || '';
const sourceName = (id) => state.sources.find((source) => source.id === id)?.name || '';

async function load() {
  if (!user) return;
  state = await request('/api/bootstrap');
  render();
}

function render() {
  $('#login-card').hidden = Boolean(user);
  $('#app').hidden = !user;
  if (!user) return;

  $('#expense-form [name=tagId]').innerHTML = state.tags.map((tag) => option(tag.id, `${tag.name} (${categoryName(tag.categoryId)})`)).join('');
  $('#expense-form [name=sourceId]').innerHTML = '<option value="">None</option>' + state.sources.map((source) => option(source.id, source.name)).join('');
  $('#tag-form [name=categoryId]').innerHTML = state.categories.map((category) => option(category.id, category.name)).join('');

  $('#analysis-table').innerHTML = `
    <thead><tr><th>Category</th><th>Limit</th><th>Spent</th><th>Remaining</th><th>Used</th></tr></thead>
    <tbody>${state.categoryAnalysis.map((row) => `
      <tr><td>${row.categoryName}</td><td>${money(row.limitAmount)}</td><td>${money(row.spentAmount)}</td><td>${money(row.remainingAmount)}</td><td>${row.usedPercent == null ? '-' : `${row.usedPercent}%`}</td></tr>
    `).join('')}</tbody>`;

  $('#expense-table').innerHTML = `
    <thead><tr><th>Date</th><th>Amount</th><th>Category</th><th>Subcategory</th><th>Source</th><th>Notes</th></tr></thead>
    <tbody>${state.expenses.map((expense) => `
      <tr><td>${expense.expenseDate}</td><td>${money(expense.amount)}</td><td>${categoryName(expense.categoryId)}</td><td>${tagName(expense.tagId)}</td><td>${sourceName(expense.sourceId)}</td><td>${expense.notes || ''}</td></tr>
    `).join('')}</tbody>`;

  $('#export-json').href = '/api/export/json';
  $('#export-json').onclick = addUserHeaderDownload('/api/export/json', 'expenses.json');
  $('#export-excel').href = '/api/export/excel';
  $('#export-excel').onclick = addUserHeaderDownload('/api/export/excel', 'expenses.xls');
}

function addUserHeaderDownload(path, filename) {
  return async (event) => {
    event.preventDefault();
    const response = await fetch(path, { headers: { 'x-user-id': user.id } });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  };
}

async function submit(formSelector, handler) {
  const form = $(formSelector);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const formData = new FormData(form);
      await handler(Object.fromEntries(formData.entries()));
      form.reset();
      await load();
    } catch (error) {
      alert(error.message);
    }
  });
}

submit('#login-form', async (input) => {
  user = await request('/api/login', { method: 'POST', body: JSON.stringify(input) });
  localStorage.setItem('expense-user', JSON.stringify(user));
});

submit('#expense-form', async (input) => request('/api/expenses', {
  method: 'POST',
  body: JSON.stringify({ amount: Number(input.amount), tagId: input.tagId, sourceId: input.sourceId || null, notes: input.notes || null }),
}));

submit('#category-form', async (input) => request('/api/categories', {
  method: 'POST',
  body: JSON.stringify({ name: input.name, limitAmount: input.limitAmount ? Number(input.limitAmount) : null, isDefault: input.isDefault === 'on' }),
}));

submit('#tag-form', async (input) => request('/api/tags', {
  method: 'POST',
  body: JSON.stringify({ categoryId: input.categoryId, name: input.name, limitAmount: input.limitAmount ? Number(input.limitAmount) : null }),
}));

submit('#source-form', async (input) => request('/api/sources', {
  method: 'POST',
  body: JSON.stringify({ name: input.name }),
}));

load();
