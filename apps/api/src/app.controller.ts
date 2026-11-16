import { Body, Controller, Get, Param, Patch, Post, Req, BadRequestException } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { ReviewStatus, TransactionType } from '@prisma/client';

@Controller()
export class AppController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('health')
  health() { return { ok: true }; }

  private transactionDetails(message: string) {
    const amountMatch = message.match(/(?:₹|rs\.?|inr\s*)\s*([\d,]+(?:\.\d{1,2})?)/i) ?? message.match(/\b(\d+(?:\.\d{1,2})?)\b/);
    const amount = Number((amountMatch?.[1] ?? '0').replace(/,/g, ''));
    const normalized = message.toLowerCase();
    const categoryHints: Record<string, string[]> = {
      food: ['swiggy', 'zomato', 'restaurant', 'cafe', 'coffee', 'lunch', 'dinner', 'food', 'grocery', 'blinkit', 'zepto'],
      travel: ['uber', 'ola', 'metro', 'flight', 'train', 'cab', 'fuel', 'parking'],
      shopping: ['amazon', 'myntra', 'shopping', 'clothes', 'store', 'mall'],
      bills: ['rent', 'electricity', 'internet', 'recharge', 'bill', 'netflix', 'subscription'],
      investment: ['investment', 'mutual fund', 'sip', 'stocks'],
    };
    const hint = Object.entries(categoryHints).find(([, words]) => words.some((word) => normalized.includes(word)))?.[0];
    return { amount, normalized, hint, description: message.replace(/(?:₹|rs\.?|inr\s*)[\d,.]+/i, '').replace(/\s+/g, ' ').trim() || 'Transaction' };
  }

  @Post('chat/transactions')
  async createChatTransaction(@Req() req: any, @Body() body: { message?: string }) {
    const message = body.message?.trim();
    if (!message) throw new Error('Please describe a transaction.');

    const user = req.user;
    const details = this.transactionDetails(message);
    if (!details.amount || details.amount < 0) throw new Error('Please include a valid amount.');

    const categories = await this.prisma.category.findMany({
      where: { userId: user.id, archived: false },
      include: { subcategories: true },
    });
    const category = categories.find((item) => item.name.toLowerCase() === details.hint)
      ?? categories.find((item) => details.normalized.includes(item.name.toLowerCase()))
      ?? categories.find((item) => item.name.toLowerCase() === 'other')
      ?? categories[0];
    const subcategory = category?.subcategories.find((item) => details.normalized.includes(item.name.toLowerCase()))
      ?? category?.subcategories[0];
    const type = details.hint === 'investment' ? TransactionType.INVESTMENT : TransactionType.EXPENSE;

    const transaction = await this.prisma.transaction.create({
      data: {
        userId: user.id,
        amount: details.amount,
        type,
        description: details.description,
        merchant: details.description,
        categoryId: category?.id ?? null,
        subcategoryId: subcategory?.id ?? null,
        reviewStatus: ReviewStatus.APPROVED,
      },
      include: { category: true, subcategory: true },
    });
    return transaction;
  }

  @Get('bootstrap')
  async bootstrap(@Req() req: any) {
    const user = req.user;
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
  async dashboard(@Req() req: any) {
    const user = req.user;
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
  async review(@Req() req: any) {
    const user = req.user;
    return this.prisma.transaction.findMany({
      where: { userId: user.id, reviewStatus: ReviewStatus.PENDING },
      include: { category: true, subcategory: true, account: true, importedMessage: true },
      orderBy: { occurredAt: 'desc' },
    });
  }

  @Patch('review/:id/approve')
  async approve(@Req() req: any, @Param('id') id: string) {
    const user = req.user;
    return this.prisma.transaction.update({
      where: { id, userId: user.id },
      data: { reviewStatus: ReviewStatus.APPROVED },
    });
  }

  @Get('transactions')
  async transactions(@Req() req: any) {
    const user = req.user;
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
  async createTransaction(@Req() req: any, @Body() body: any) {
    const user = req.user;
    if (body.categoryId && !(await this.prisma.category.findFirst({ where: { id: body.categoryId, userId: user.id } }))) throw new BadRequestException('Invalid category.');
    if (body.subcategoryId && !(await this.prisma.subcategory.findFirst({ where: { id: body.subcategoryId, categoryId: body.categoryId, category: { userId: user.id } } }))) throw new BadRequestException('Invalid subcategory.');
    if (body.accountId && !(await this.prisma.account.findFirst({ where: { id: body.accountId, userId: user.id } }))) throw new BadRequestException('Invalid account.');
    if (Array.isArray(body.split)) for (const split of body.split) {
      if (split.friendId && !(await this.prisma.friend.findFirst({ where: { id: split.friendId, userId: user.id } }))) throw new BadRequestException('Invalid friend.');
    }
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
  async categories(@Req() req: any) {
    const user = req.user;
    return this.prisma.category.findMany({ where: { userId: user.id, archived: false }, include: { subcategories: true } });
  }

  @Post('categories')
  async createCategory(@Req() req: any, @Body() body: any) {
    const user = req.user;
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
  async friends(@Req() req: any) {
    const user = req.user;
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
