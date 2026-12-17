import { describe, expect, it } from 'vitest';
import { categoryForMerchant, merchantGroup } from './categorize';

const mine = [
  { id: 'food', name: 'Food', kind: 'expense' }, { id: 'bills', name: 'Bills', kind: 'expense' },
  { id: 'shop', name: 'Shopping', kind: 'expense' }, { id: 'travel', name: 'Travel', kind: 'expense' },
  { id: 'inv', name: 'Investment', kind: 'expense' }, { id: 'other', name: 'Other', kind: 'expense' },
  { id: 'mummy', name: 'Mummy', kind: 'expense' }, { id: 'salary', name: 'Salary', kind: 'income' },
];
const pick = (merchant: string, raw = '', type = 'EXPENSE', categories = mine) => categoryForMerchant(categories, merchant, raw, type)?.id ?? null;

describe('category from merchant', () => {
  it('maps well-known Indian merchants onto the user\'s own categories', () => {
    expect(pick('Swiggy Limited', 'swiggy.stores@axb')).toBe('food');
    expect(pick('Zomato Ltd')).toBe('food');
    expect(pick('Chai Point')).toBe('food');
    expect(pick('Blinkit')).toBe('food'); // no Groceries category, so groceries fall back to Food
    expect(pick('Uber India')).toBe('travel'); // no Transport category, so Travel
    expect(pick('Indian Oil Petrol Pump')).toBe('travel');
    expect(pick('IRCTC')).toBe('travel');
    expect(pick('Amazon Pay India')).toBe('shop');
    expect(pick('Myntra')).toBe('shop');
    expect(pick('Airtel Prepaid Recharge')).toBe('bills');
    expect(pick('BESCOM electricity')).toBe('bills');
    expect(pick('CRED Club')).toBe('bills');
    expect(pick('Zerodha Broking')).toBe('inv');
    expect(pick('Groww', 'groww.brk@validicici')).toBe('inv');
  });
  it('prefers a more specific category when the user has one', () => {
    const withMore = [...mine, { id: 'groc', name: 'Groceries', kind: 'expense' }, { id: 'tr', name: 'Transport', kind: 'expense' }, { id: 'ent', name: 'Entertainment', kind: 'expense' }];
    expect(pick('Zepto', '', 'EXPENSE', withMore)).toBe('groc');
    expect(pick('Rapido', '', 'EXPENSE', withMore)).toBe('tr');
    expect(pick('Netflix', '', 'EXPENSE', withMore)).toBe('ent');
  });
  it('leaves unknown merchants, people and missing categories uncategorized', () => {
    expect(pick('Ravi Kumar', 'ravi.kumar@okaxis')).toBeNull();
    expect(pick('UPI payment')).toBeNull();
    expect(pick('Netflix')).toBe('bills'); // no Subscriptions/Entertainment category, so Bills
  });
  it('does not misread lookalike words', () => {
    expect(merchantGroup('Public Library', '', 'EXPENSE')).toBe(null);
    expect(merchantGroup('Torrent Power', '', 'EXPENSE')).toBe('bills');
    expect(merchantGroup('JioMart', '', 'EXPENSE')).toBe('groceries');
    expect(merchantGroup('HDFC Bank Prepaid Card', '', 'EXPENSE')).toBe(null);
  });
  it('only gives income categories to income', () => {
    expect(pick('ACME PAYROLL SALARY', '', 'INCOME')).toBe('salary');
    expect(pick('Swiggy refund', '', 'INCOME')).toBeNull();
  });
});

describe('categories for real merchants', () => {
  it('sorts subscriptions and mutual fund mandates', () => {
    expect(pick('OPENAI CHATGPT SUBSCR')).toBe('bills');
    expect(pick('MF Utilities India Pvt Ltd')).toBe('inv');
    expect(pick('Blinkit')).toBe('food');
  });
});
