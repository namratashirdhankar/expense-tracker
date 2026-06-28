let user = JSON.parse(localStorage.getItem('expense-user') || 'null');
let state = { categories: [], tags: [], sources: [], expenses: [], categoryAnalysis: [] };
let currentPage = location.hash.replace('#', '') || 'home';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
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
  if (!user) {
    render();
    return;
  }
  state = await request('/api/bootstrap');
  render();
}

function showPage(page) {
  currentPage = page || 'home';
  $$('.page').forEach((section) => { section.hidden = section.id !== `page-${currentPage}`; });
  $$('.tabs a').forEach((link) => link.classList.toggle('active', link.dataset.page === currentPage));
}

function expenseRows(expenses) {
  if (!expenses.length) return '<tr><td colspan="6" class="empty">No expenses yet.</td></tr>';
  return expenses.map((expense) => `
    <tr>
      <td>${expense.expenseDate}</td>
      <td>${money(expense.amount)}</td>
      <td>${categoryName(expense.categoryId)}</td>
      <td>${tagName(expense.tagId)}</td>
      <td>${sourceName(expense.sourceId)}</td>
      <td>${expense.notes || ''}</td>
    </tr>
  `).join('');
}

function renderExpenseTable(selector, expenses) {
  $(selector).innerHTML = `
    <thead><tr><th>Date</th><th>Amount</th><th>Category</th><th>Subcategory</th><th>Source</th><th>Notes</th></tr></thead>
    <tbody>${expenseRows(expenses)}</tbody>`;
}

function render() {
  $('#login-card').hidden = Boolean(user);
  $('#app').hidden = !user;
  if (!user) return;

  const sortedExpenses = [...state.expenses].sort((a, b) => `${b.expenseDate}${b.createdAt}`.localeCompare(`${a.expenseDate}${a.createdAt}`));
  const recentExpenses = sortedExpenses.slice(0, 5);

  $('#expense-form [name=tagId]').innerHTML = state.tags.map((tag) => option(tag.id, `${tag.name} (${categoryName(tag.categoryId)})`)).join('');
  $('#expense-form [name=sourceId]').innerHTML = '<option value="">None</option>' + state.sources.map((source) => option(source.id, source.name)).join('');
  $('#tag-form [name=categoryId]').innerHTML = state.categories.map((category) => option(category.id, category.name)).join('');

  $('#category-table').innerHTML = `
    <thead><tr><th>Name</th><th>Limit</th><th>Default</th></tr></thead>
    <tbody>${state.categories.map((category) => `
      <tr><td>${category.name}</td><td>${money(category.limitAmount)}</td><td>${category.isDefault ? 'Yes' : 'No'}</td></tr>
    `).join('') || '<tr><td colspan="3" class="empty">No categories yet.</td></tr>'}</tbody>`;

  $('#tag-table').innerHTML = `
    <thead><tr><th>Name</th><th>Category</th><th>Limit</th></tr></thead>
    <tbody>${state.tags.map((tag) => `
      <tr><td>${tag.name}</td><td>${categoryName(tag.categoryId)}</td><td>${money(tag.limitAmount)}</td></tr>
    `).join('') || '<tr><td colspan="3" class="empty">No tags yet.</td></tr>'}</tbody>`;

  $('#analysis-table').innerHTML = `
    <thead><tr><th>Category</th><th>Limit</th><th>Spent</th><th>Remaining</th><th>Used</th></tr></thead>
    <tbody>${state.categoryAnalysis.map((row) => `
      <tr><td>${row.categoryName}</td><td>${money(row.limitAmount)}</td><td>${money(row.spentAmount)}</td><td>${money(row.remainingAmount)}</td><td>${row.usedPercent == null ? '-' : `${row.usedPercent}%`}</td></tr>
    `).join('') || '<tr><td colspan="5" class="empty">No report data yet.</td></tr>'}</tbody>`;

  renderExpenseTable('#recent-expense-table', recentExpenses);
  renderExpenseTable('#expense-table', sortedExpenses);

  $('#export-json').onclick = addUserHeaderDownload('/api/export/json', 'expenses.json');
  $('#export-excel').onclick = addUserHeaderDownload('/api/export/excel', 'expenses.xls');
  showPage(currentPage);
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

$$('.tabs a').forEach((link) => {
  link.addEventListener('click', (event) => {
    event.preventDefault();
    location.hash = link.dataset.page;
    showPage(link.dataset.page);
  });
});

window.addEventListener('hashchange', () => showPage(location.hash.replace('#', '') || 'home'));

submit('#login-form', async (input) => {
  user = await request('/api/login', { method: 'POST', body: JSON.stringify(input) });
  localStorage.setItem('expense-user', JSON.stringify(user));
  currentPage = 'home';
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
