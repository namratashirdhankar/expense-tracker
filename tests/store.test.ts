import { expect, test } from 'bun:test';
import { ExpenseStore } from '../src/store';

test('adding an expense derives category from selected subcategory', () => {
  const store = new ExpenseStore();
  const user = store.login('Test User', 'test@example.com');
  const tag = store.listTags(user.id)[0];
  const expense = store.addExpense({ userId: user.id, amount: 25, tagId: tag.id });

  expect(expense.categoryId).toBe(tag.categoryId);
  expect(expense.amount).toBe(25);
});

test('category limit analysis calculates remaining amount', () => {
  const store = new ExpenseStore();
  const user = store.login('Test User', 'limit@example.com');
  const category = store.addCategory(user.id, 'Bills', 100, false);
  const tag = store.addTag(user.id, category.id, 'Electricity', null);
  store.addExpense({ userId: user.id, amount: 30, tagId: tag.id });

  const analysis = store.categoryLimitAnalysis(user.id).find((row) => row.categoryId === category.id);
  expect(analysis?.remainingAmount).toBe(70);
});
