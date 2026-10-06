import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ReviewStatus, TransactionType } from '@prisma/client';

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  private async user() {
    return this.prisma.user.findUniqueOrThrow({ where: { email: 'demo@expensepilot.app' } });
  }

  @Get('health')
  health() { return { ok: true }; }

  @Get('bootstrap')
  async bootstrap() {
    const user = await this.user();
    const [categories, accounts, rawFriends] = await Promise.all([
      this.prisma.category.findMany({
        where: { userId: user.id, archived: false },
        include: { subcategories: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.account.findMany({ where: { userId: user.id, active: true } }),
      this.prisma.friend.findMany({
        where: { userId: user.id },
        include: { splits: { include: { transaction: true } } },
        orderBy: { name: 'asc' },
      }),
    ]);

    const friends = rawFriends.map((friend) => ({
      id: friend.id,
      userId: friend.userId,
      name: friend.name,
      email: friend.email,
      avatarSeed: friend.avatarSeed,
      owed: friend.splits
        .filter((split) => !split.isUser && split.transaction.type === TransactionType.FRIEND_EXPENSE)
        .reduce((sum, split) => sum + Number(split.amount), 0),
    }));

    return { user, categories, accounts, friends };
  }

  @Get('dashboard')
  async dashboard() {
    const user = await this.user();
    const transactions = await this.prisma.transaction.findMany({
      where: { userId: user.id, reviewStatus: ReviewStatus.APPROVED },
      include: { category: true, splits: true },
      orderBy: { occurredAt: 'desc' },
    });

    let income = 0;
    let expenses = 0;
    let investments = 0;
    let receivable = 0;

    for (const tx of transactions) {
      const amount = Number(tx.amount);
      if (tx.type === TransactionType.INCOME) income += amount;
      if (tx.type === TransactionType.INVESTMENT) investments += amount;
      if (tx.type === TransactionType.EXPENSE || tx.type === TransactionType.FRIEND_EXPENSE) {
        const mySplit = tx.splits.find((split) => split.isUser);
        expenses += tx.type === TransactionType.FRIEND_EXPENSE && mySplit ? Number(mySplit.amount) : amount;
      }
      if (tx.type === TransactionType.FRIEND_EXPENSE) {
        receivable += tx.splits
          .filter((split) => !split.isUser)
          .reduce((sum, split) => sum + Number(split.amount), 0);
      }
    }

    const pending = await this.prisma.transaction.count({
      where: { userId: user.id, reviewStatus: ReviewStatus.PENDING },
    });
    const saved = income - expenses - investments;
    const budget = 80000;

    return {
      income,
      expenses,
      investments,
      saved,
      receivable,
      payable: 0,
      pending,
      budget,
      budgetUsedPercent: Math.min(100, Math.round((expenses / budget) * 100)),
      recent: transactions.slice(0, 6),
    };
  }

  @Get('review')
  async review() {
    const user = await this.user();
    return this.prisma.transaction.findMany({
      where: { userId: user.id, reviewStatus: ReviewStatus.PENDING },
      include: { category: true, subcategory: true, account: true, importedMessage: true },
      orderBy: { occurredAt: 'desc' },
    });
  }

  @Patch('review/:id/approve')
  async approve(@Param('id') id: string) {
    const user = await this.user();
    return this.prisma.transaction.update({
      where: { id, userId: user.id },
      data: { reviewStatus: ReviewStatus.APPROVED },
    });
  }

  @Get('transactions')
  async transactions() {
    const user = await this.user();
    return this.prisma.transaction.findMany({
      where: { userId: user.id },
      include: {
        category: true,
        subcategory: true,
        account: true,
        splits: { include: { friend: true } },
      },
      orderBy: { occurredAt: 'desc' },
    });
  }

  @Post('transactions')
  async createTransaction(@Body() body: any) {
    const user = await this.user();
    const tx = await this.prisma.transaction.create({
      data: {
        userId: user.id,
        amount: Number(body.amount),
        type: body.split?.length
          ? TransactionType.FRIEND_EXPENSE
          : (body.type ?? TransactionType.EXPENSE),
        description: body.description || 'Transaction',
        categoryId: body.categoryId || null,
        subcategoryId: body.subcategoryId || null,
        accountId: body.accountId || null,
        reviewStatus: ReviewStatus.APPROVED,
        occurredAt: body.occurredAt ? new Date(body.occurredAt) : new Date(),
      },
    });

    if (Array.isArray(body.split) && body.split.length) {
      await this.prisma.transactionSplit.createMany({
        data: body.split.map((split: any) => ({
          transactionId: tx.id,
          friendId: split.friendId || null,
          label: split.label,
          amount: Number(split.amount),
          isUser: Boolean(split.isUser),
        })),
      });
    }

    return this.prisma.transaction.findUnique({
      where: { id: tx.id },
      include: { splits: true, category: true, subcategory: true },
    });
  }

  @Get('categories')
  async categories() {
    const user = await this.user();
    return this.prisma.category.findMany({
      where: { userId: user.id, archived: false },
      include: { subcategories: true },
    });
  }

  @Post('categories')
  async createCategory(@Body() body: any) {
    const user = await this.user();
    return this.prisma.category.create({
      data: {
        userId: user.id,
        name: body.name,
        icon: body.icon || '✨',
        kind: body.kind || 'expense',
        monthlyLimit: body.monthlyLimit ? Number(body.monthlyLimit) : null,
        subcategories: body.subcategory ? { create: [{ name: body.subcategory }] } : undefined,
      },
      include: { subcategories: true },
    });
  }

  @Get('friends')
  async friends() {
    const user = await this.user();
    const friends = await this.prisma.friend.findMany({
      where: { userId: user.id },
      include: { splits: { include: { transaction: true } } },
      orderBy: { name: 'asc' },
    });

    return friends.map((friend) => ({
      ...friend,
      owed: friend.splits
        .filter((split) => !split.isUser && split.transaction.type === TransactionType.FRIEND_EXPENSE)
        .reduce((sum, split) => sum + Number(split.amount), 0),
    }));
  }
}
