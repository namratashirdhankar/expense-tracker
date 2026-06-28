export type User = {
  id: string;
  name: string;
  email: string;
};

export type Category = {
  id: string;
  userId: string;
  name: string;
  limitAmount: number | null;
  isDefault: boolean;
  archived: boolean;
};

export type Tag = {
  id: string;
  userId: string;
  categoryId: string;
  name: string;
  limitAmount: number | null;
  archived: boolean;
};

export type Source = {
  id: string;
  userId: string;
  name: string;
  archived: boolean;
};

export type Expense = {
  id: string;
  userId: string;
  expenseDate: string;
  amount: number;
  categoryId: string;
  tagId: string;
  sourceId: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ReminderPreference = {
  userId: string;
  enabled: boolean;
  dailyTime: string;
  timezone: string;
};
