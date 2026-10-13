import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
} as Response);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

beforeEach(() => {
  const bootstrap = {
    user: { name:'Namrata', email:'namrata@example.com' },
    categories: [
      { id:'food', name:'Food', icon:'🍔', kind:'expense', monthlyLimit:80000, subcategories:[{id:'dining',name:'Dining'},{id:'delivery',name:'Delivery'}] },
      { id:'salary', name:'Salary', icon:'💼', kind:'income', subcategories:[{id:'salary-sub',name:'Salary'}] },
      { id:'travel', name:'Travel', icon:'✈️', kind:'expense', subcategories:[{id:'cab',name:'Cab'}] },
    ],
    friends: [{ id:'s', name:'Shashank', owed:800 },{ id:'o', name:'Om', owed:800 }],
    accounts: [{ id:'hdfc', name:'HDFC Diners', maskedId:'•••• 4821' },{id:'axis',name:'Axis Bank',maskedId:'•••• 9012'}],
    gmail: { lastSyncAt:'2026-10-12T12:00:00Z', gmailConnectedAt:'2026-10-11T12:00:00Z' },
  };
  let dashboard = { income:203000, expenses:58420, investments:40000, saved:104580, receivable:1600, payable:0, pending:2, budget:80000, budgetUsedPercent:73 };
  let review:any[] = [
    { id:'t3', merchant:'Swiggy', description:'Swiggy', amount:1240, type:'EXPENSE', reviewStatus:'PENDING', occurredAt:'2026-10-05T12:00:00Z', category:{id:'food',name:'Food',icon:'🍔'}, subcategory:{id:'delivery',name:'Delivery'}, account:{name:'HDFC Diners'}, splits:[], importedMessage:{confidence:'high'} },
    { id:'t4', merchant:'Bank Alert', description:'Unknown merchant', amount:900, type:'EXPENSE', reviewStatus:'PENDING', occurredAt:'2026-10-05T11:00:00Z', category:{id:'food',name:'Food',icon:'🍔'}, subcategory:{id:'dining',name:'Dining'}, account:{name:'HDFC Diners'}, splits:[], importedMessage:{confidence:'medium'} },
  ];
  let transactions:any[] = [
    { id:'t1', amount:203000, type:'INCOME', reviewStatus:'APPROVED', description:'October Salary', occurredAt:'2026-10-01T09:00:00Z', category:{id:'salary',name:'Salary',icon:'💼'}, subcategory:{id:'salary-sub',name:'Salary'}, splits:[] },
    { id:'t2', amount:2400, type:'FRIEND_EXPENSE', reviewStatus:'APPROVED', description:'Dinner at Toit', merchant:'TOIT', occurredAt:'2026-10-04T14:00:00Z', category:{id:'food',name:'Food',icon:'🍔'}, subcategory:{id:'dining',name:'Dining'}, account:{name:'HDFC Diners',maskedId:'•••• 4821'}, splits:[{id:'s1',label:'Me',amount:800,isUser:true},{id:'s2',label:'Shashank',amount:800,isUser:false}] },
    ...review,
  ];
  let synced = false;

  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0];
    const method = String(init?.method || 'GET').toUpperCase();
    if (url.endsWith('/bootstrap') && method === 'GET') return jsonResponse(bootstrap);
    if (url.endsWith('/dashboard') && method === 'GET') return jsonResponse(dashboard);
    if (url.endsWith('/review') && method === 'GET') return jsonResponse(review);
    if (url.endsWith('/transactions') && method === 'GET') return jsonResponse(transactions);

    if (url.includes('/review/') && url.endsWith('/category') && method === 'PATCH') {
      const id = url.split('/review/')[1].split('/category')[0];
      const body = JSON.parse(String(init?.body || '{}'));
      const category:any = bootstrap.categories.find(item => item.id === body.categoryId);
      const subcategory:any = category?.subcategories.find((item:any) => item.id === body.subcategoryId);
      review = review.map(tx => tx.id === id ? {...tx,category:category?{id:category.id,name:category.name,icon:category.icon}:null,subcategory:subcategory?{id:subcategory.id,name:subcategory.name}:null} : tx);
      transactions = transactions.map(tx => tx.id === id ? {...tx,category:category?{id:category.id,name:category.name,icon:category.icon}:null,subcategory:subcategory?{id:subcategory.id,name:subcategory.name}:null} : tx);
      return jsonResponse({ok:true,id,categoryId:body.categoryId,subcategoryId:body.subcategoryId||null});
    }

    if (url.includes('/review/') && url.endsWith('/approve') && method === 'PATCH') {
      const id = url.split('/review/')[1].split('/approve')[0];
      const body = JSON.parse(String(init?.body || '{}'));
      const item:any = review.find(tx => tx.id === id);
      review = review.filter(tx => tx.id !== id);
      transactions = transactions.map(tx => tx.id === id ? {...tx,reviewStatus:'APPROVED',category:body.categoryId?bootstrap.categories.find(c=>c.id===body.categoryId)||tx.category:tx.category} : tx);
      if (item) {
        dashboard = {...dashboard, expenses:dashboard.expenses + item.amount, saved:dashboard.saved - item.amount, pending:Math.max(0,dashboard.pending-1), budgetUsedPercent:Math.min(100,Math.round(((dashboard.expenses+item.amount)/dashboard.budget)*100))};
      }
      return jsonResponse({ok:true,id,reviewStatus:'APPROVED'});
    }

    if (url.endsWith('/gmail/sync') && method === 'POST') {
      if (!synced) {
        synced = true;
        const imported:any = { id:'t5', merchant:'Cafe', description:'Card transaction Cafe', amount:450, type:'EXPENSE', reviewStatus:'PENDING', occurredAt:'2026-10-06T12:00:00Z', category:{id:'food',name:'Food',icon:'🍔'}, account:{name:'HDFC Diners'}, splits:[], importedMessage:{confidence:'high'} };
        review = [imported,...review]; transactions = [imported,...transactions]; dashboard = {...dashboard,pending:dashboard.pending+1};
        return jsonResponse({imported:1,duplicates:0,checked:10});
      }
      return jsonResponse({imported:0,duplicates:1,checked:10});
    }

    if (url.endsWith('/settings/monthly-spending-limit') && method === 'PATCH') {
      const body = JSON.parse(String(init?.body || '{}'));
      dashboard = {...dashboard,budget:Number(body.monthlySpendingLimit),budgetUsedPercent:Math.min(100,Math.round((dashboard.expenses/Number(body.monthlySpendingLimit))*100))};
      return jsonResponse({monthlySpendingLimit:Number(body.monthlySpendingLimit)});
    }

    if (url.endsWith('/transactions') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}'));
      const tx:any = {id:'tx-new',amount:Number(body.amount),type:body.split?.length?'FRIEND_EXPENSE':body.type,reviewStatus:'APPROVED',description:body.description,occurredAt:'2026-10-12T12:00:00Z',category:{id:'food',name:'Food'},account:body.accountId?{name:body.accountId==='axis'?'Axis Bank':'HDFC Diners'}:null,splits:body.split||[]};
      transactions = [tx,...transactions];
      return jsonResponse(tx,201);
    }

    if (url.endsWith('/categories') && method === 'POST') {
      const body = JSON.parse(String(init?.body || '{}'));
      return jsonResponse({id:'c-new',name:body.name,kind:'expense',monthlyLimit:body.monthlyLimit,subcategories:[]},201);
    }

    return jsonResponse({});
  }));
});

async function openTab(name:string) {
  const navElement = await screen.findByRole('navigation', { name:'Main navigation' });
  const nav = within(navElement);
  fireEvent.click(nav.getByRole('button', { name:new RegExp(name,'i') }));
}

describe('ExpensePilot full app flows', () => {
  it('navigates through every main app tab without dummy data', async () => {
    render(<App />);
    expect(await screen.findByText(/Make your money/i)).toBeInTheDocument();
    expect(screen.queryByText(/Demo mode/i)).not.toBeInTheDocument();
    const nav = within(document.querySelector('.bottom-nav') as HTMLElement);
    fireEvent.click(nav.getByRole('button', { name:/Transactions/i })); expect(screen.getByRole('heading', { name:'Transactions' })).toBeInTheDocument();
    fireEvent.click(nav.getByRole('button', { name:/Review/i })); expect(screen.getByRole('heading', { name:/Review Inbox/i })).toBeInTheDocument();
    fireEvent.click(nav.getByRole('button', { name:/Friends/i })); expect(screen.getByRole('heading', { name:'Friends' })).toBeInTheDocument();
    fireEvent.click(nav.getByRole('button', { name:/Categories/i })); expect(screen.getByRole('heading', { name:'Categories' })).toBeInTheDocument();
    fireEvent.click(nav.getByRole('button', { name:/Home/i })); expect(screen.getByText(/Make your money/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name:'Add transaction' })); expect(screen.getByRole('heading', { name:'Add expense' })).toBeInTheDocument();
  });

  it('tags a Review Inbox amount to a category and persists the choice', async () => {
    render(<App />); await openTab('Review');
    const card = screen.getByText('Swiggy').closest('.review-card') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', {name:/Travel/i}));
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/review/t3/category'),expect.objectContaining({method:'PATCH',body:expect.stringContaining('"categoryId":"travel"')})));
    expect(within(card).getByRole('button',{name:/Travel/i})).toHaveAttribute('aria-pressed','true');
  });

  it('approves immediately and keeps the transaction in Transactions', async () => {
    render(<App />); await openTab('Review');
    expect(screen.getByText('Swiggy')).toBeInTheDocument();
    const card = screen.getByText('Swiggy').closest('.review-card') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', {name:'Approve'}));
    await waitFor(()=>expect(screen.queryByText('Swiggy')).not.toBeInTheDocument());
    await openTab('Transactions');
    const txCard = screen.getByText('Swiggy').closest('.transaction-card') as HTMLElement;
    expect(within(txCard).getByText('Approved')).toBeInTheDocument();
  });

  it('syncs once, refreshes the inbox, and does not duplicate on the next sync', async () => {
    render(<App />); await screen.findByText(/Make your money/i);
    const sync = screen.getByRole('button',{name:/Sync bank transactions/i});
    fireEvent.click(sync);
    await waitFor(()=>expect(screen.getByText(/1 new transaction added to Review/i)).toBeInTheDocument());
    await openTab('Review');
    expect(await screen.findByText('Cafe')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/Sync bank transactions/i}));
    await waitFor(()=>expect(screen.getByText(/No new bank transactions/i)).toBeInTheDocument());
    expect(screen.getAllByText('Cafe')).toHaveLength(1);
  });

  it('saves the monthly limit immediately and keeps the new value on the dashboard', async () => {
    render(<App />); await screen.findByText(/Make your money/i);
    fireEvent.click(screen.getByRole('button',{name:'Edit limit'}));
    fireEvent.change(screen.getByLabelText('Monthly spending limit'),{target:{value:'60000'}});
    fireEvent.click(screen.getByRole('button',{name:'Save'}));
    await waitFor(()=>expect(screen.getByText('₹60,000')).toBeInTheDocument());
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/settings/monthly-spending-limit'),expect.objectContaining({method:'PATCH'}));
  });

  it('uses the selected payment account when saving a transaction', async () => {
    render(<App />); await screen.findByText(/Make your money/i); fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
    fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'250'}});
    fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Coffee'}});
    fireEvent.change(screen.getByLabelText('Payment account'),{target:{value:'axis'}});
    fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/transactions'),expect.objectContaining({method:'POST',body:expect.stringContaining('"accountId":"axis"')})));
    expect(await screen.findByRole('heading',{name:'Transactions'})).toBeInTheDocument();
  });

  it('filters transactions and creates a category', async () => {
    render(<App />); await openTab('Transactions');
    const filters = screen.getByRole('tablist',{name:'Transaction filters'});
    fireEvent.click(within(filters).getByRole('tab',{name:'Income'}));
    expect(screen.getByText('October Salary')).toBeInTheDocument();
    expect(screen.queryByText('TOIT')).not.toBeInTheDocument();
    fireEvent.click(within(document.querySelector('.bottom-nav') as HTMLElement).getByRole('button',{name:/Categories/i}));
    fireEvent.click(screen.getByRole('button',{name:/Add category/i}));
    fireEvent.change(screen.getByPlaceholderText('e.g. Family'),{target:{value:'Health'}});
    fireEvent.click(screen.getByRole('button',{name:'Create category'}));
    expect(await screen.findByText('Health')).toBeInTheDocument();
  });
});