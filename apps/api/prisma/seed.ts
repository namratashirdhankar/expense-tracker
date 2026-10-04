import { PrismaClient, ReviewStatus, TransactionType } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const user = await prisma.user.upsert({
    where: { email: 'demo@expensepilot.app' },
    update: {},
    create: { name: 'Namrata', email: 'demo@expensepilot.app' },
  });

  const defs = [
    ['Food', '🍔', ['Dining', 'Delivery', 'Groceries']],
    ['Rent', '🏠', []],
    ['Shopping', '🛍️', ['Clothing', 'Online']],
    ['Travel', '✈️', ['Cab', 'Flight', 'Train']],
    ['Bills', '💳', ['Credit Card', 'Utilities']],
    ['Investment', '📈', ['SIP', 'Stocks']],
    ['Salary', '💼', ['Salary']],
  ] as const;

  const categories: Record<string, any> = {};
  for (const [name, icon, subs] of defs) {
    const category = await prisma.category.upsert({
      where: { userId_name: { userId: user.id, name } },
      update: {},
      create: {
        userId: user.id,
        name,
        icon,
        kind: name === 'Salary' ? 'income' : 'expense',
        monthlyLimit: name === 'Food' ? 80000 : null,
      },
      include: { subcategories: true },
    });

    for (const sub of subs) {
      await prisma.subcategory.upsert({
        where: { categoryId_name: { categoryId: category.id, name: sub } },
        update: {},
        create: { categoryId: category.id, name: sub },
      });
    }

    categories[name] = await prisma.category.findUnique({
      where: { id: category.id },
      include: { subcategories: true },
    });
  }

  const card = await prisma.account.upsert({
    where: { userId_name: { userId: user.id, name: 'HDFC Diners' } },
    update: {},
    create: {
      userId: user.id,
      name: 'HDFC Diners',
      type: 'credit_card',
      provider: 'HDFC',
      maskedId: '•••• 4821',
    },
  });

  const friends = [];
  for (const name of ['Shashank', 'Om', 'Rahul', 'Priya']) {
    const existing = await prisma.friend.findFirst({ where: { userId: user.id, name } });
    friends.push(existing ?? await prisma.friend.create({
      data: { userId: user.id, name, avatarSeed: name },
    }));
  }

  if (await prisma.transaction.count({ where: { userId: user.id } })) return;

  const salarySub = categories.Salary.subcategories.find((s: any) => s.name === 'Salary');
  await prisma.transaction.create({
    data: {
      userId: user.id,
      amount: 203000,
      type: TransactionType.INCOME,
      description: 'October Salary',
      categoryId: categories.Salary.id,
      subcategoryId: salarySub.id,
      reviewStatus: ReviewStatus.APPROVED,
      occurredAt: new Date('2026-10-01T09:00:00Z'),
    },
  });

  const dining = categories.Food.subcategories.find((s: any) => s.name === 'Dining');
  const shared = await prisma.transaction.create({
    data: {
      userId: user.id,
      amount: 2400,
      type: TransactionType.FRIEND_EXPENSE,
      description: 'Dinner at Toit',
      merchant: 'TOIT',
      categoryId: categories.Food.id,
      subcategoryId: dining.id,
      accountId: card.id,
      reviewStatus: ReviewStatus.APPROVED,
      occurredAt: new Date('2026-10-04T14:00:00Z'),
    },
  });

  await prisma.transactionSplit.createMany({
    data: [
      { transactionId: shared.id, label: 'Me', amount: 800, isUser: true },
      { transactionId: shared.id, label: 'Shashank', amount: 800, friendId: friends[0].id },
      { transactionId: shared.id, label: 'Om', amount: 800, friendId: friends[1].id },
    ],
  });

  const pending = [
    ['Swiggy', 1240, 'Food', 'Delivery', 'high'],
    ['Amazon', 1999, 'Shopping', 'Online', 'high'],
    ['Uber', 320, 'Travel', 'Cab', 'high'],
    ['Zomato', 650, 'Food', 'Dining', 'high'],
  ] as const;

  for (let i = 0; i < pending.length; i++) {
    const [merchant, amount, categoryName, subName, confidence] = pending[i];
    const category = categories[categoryName];
    const sub = category.subcategories.find((s: any) => s.name === subName);
    const tx = await prisma.transaction.create({
      data: {
        userId: user.id,
        amount,
        type: TransactionType.EXPENSE,
        description: merchant,
        merchant,
        categoryId: category.id,
        subcategoryId: sub.id,
        accountId: card.id,
        reviewStatus: ReviewStatus.PENDING,
        occurredAt: new Date('2026-10-0' + Math.max(1, 4 - i) + 'T12:00:00Z'),
      },
    });

    await prisma.importedMessage.create({
      data: {
        userId: user.id,
        providerMessageId: 'demo-' + i,
        sender: 'alerts@bank.example',
        subject: 'Transaction ' + merchant,
        confidence,
        transactionId: tx.id,
      },
    });
  }
}

main().finally(() => prisma.$disconnect());
