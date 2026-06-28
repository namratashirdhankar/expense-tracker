import { expect, test } from 'bun:test';
import { StoreService } from '../src/common/store.service';

test('expense category is derived from selected subcategory', () => {
  const store = new StoreService();
  const user = store.login('Test User', 'test@example.com');
  const tag = store.listTags(user.id)[0];
  const expense = store.addExpense({ userId: user.id, amount: 20, tagId: tag.id });
  expect(expense.categoryId).toBe(tag.categoryId);
});
