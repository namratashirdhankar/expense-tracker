export type User = { id: string; name: string; email: string };
export type Category = { id: string; userId: string; name: string; limitAmount: number | null; isDefault: boolean };
export type Tag = { id: string; userId: string; categoryId: string; name: string; limitAmount: number | null };
export type Source = { id: string; userId: string; name: string };
export type Expense = { id: string; userId: string; expenseDate: string; amount: number; categoryId: string; tagId: string; sourceId: string | null; notes: string | null; createdAt: string };
export type CategoryAnalysis = { categoryId: string; categoryName: string; limitAmount: number | null; spentAmount: number; remainingAmount: number | null; usedPercent: number | null };
export type Bootstrap = { categories: Category[]; tags: Tag[]; sources: Source[]; expenses: Expense[]; categoryAnalysis: CategoryAnalysis[] };
