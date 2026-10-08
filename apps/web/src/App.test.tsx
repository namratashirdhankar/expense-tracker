import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';

const jsonResponse = (body: unknown) => Promise.resolve({ ok: true, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

beforeEach(() => {
  const bootstrap = {
    user: { name: 'Namrata' },
    categories: [
      { id:'food', name:'Food', icon:'🍔', kind:'expense', monthlyLimit:80000, subcategories:[{id:'dining',name:'Dining'},{id:'delivery',name:'Delivery'}] },
      { id:'salary', name:'Salary', icon:'💼', kind:'income', subcategories:[{id:'salary-sub',name:'Salary'}] },
      { id:'travel', name:'Travel', icon:'✈️', kind:'expense', subcategories:[{id:'cab',name:'Cab'}] },
    ],
    friends: [{ id:'s', name:'Shashank', owed:800 },{ id:'o', name:'Om', owed:800 },{ id:'r', name:'Rahul', owed:0 },{ id:'p', name:'Priya', owed:0 }],
    accounts: [{ id:'hdfc', name:'HDFC Diners', maskedId:'•••• 4821' }],
  };
  const dashboard = { income:203000, expenses:58420, investments:40000, saved:104580, receivable:1600, payable:0, pending:2, budget:80000, budgetUsedPercent:73 };
  const review = [
    { id:'1', merchant:'Swiggy', description:'Swiggy', amount:1240, category:{name:'Food'}, subcategory:{name:'Delivery'}, account:{name:'HDFC Diners'}, importedMessage:{confidence:'high'} },
    { id:'2', merchant:'Bank Alert', description:'Unknown merchant', amount:900, category:{name:'Food'}, subcategory:{name:'Dining'}, account:{name:'HDFC Diners'}, importedMessage:{confidence:'medium'} },
  ];
  const transactions = [
    { id:'t1', amount:203000, type:'INCOME', reviewStatus:'APPROVED', description:'October Salary', occurredAt:'2026-10-01T09:00:00Z', category:{name:'Salary',icon:'💼'}, subcategory:{name:'Salary'} },
    { id:'t2', amount:2400, type:'FRIEND_EXPENSE', reviewStatus:'APPROVED', description:'Dinner at Toit', merchant:'TOIT', occurredAt:'2026-10-04T14:00:00Z', category:{name:'Food',icon:'🍔'}, subcategory:{name:'Dining'}, account:{name:'HDFC Diners',maskedId:'•••• 4821'}, splits:[{id:'s1',label:'Me',amount:800,isUser:true},{id:'s2',label:'Shashank',amount:800,isUser:false}] },
  ];

  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/bootstrap')) return jsonResponse(bootstrap);
    if (url.endsWith('/dashboard')) return jsonResponse(dashboard);
    if (url.endsWith('/review')) return jsonResponse(review);
    if (url.endsWith('/transactions') && (!init || !init.method || init.method === 'GET')) return jsonResponse(transactions);
    if (url.includes('/review/') && init?.method === 'PATCH') return jsonResponse({ ok:true });
    if (url.endsWith('/transactions') && init?.method === 'POST') return jsonResponse({ id:'tx-1' });
    if (url.endsWith('/categories') && init?.method === 'POST') return jsonResponse({ id:'c-new', name:'Health', subcategories:[] });
    return jsonResponse({});
  }));
});

describe('ExpensePilot navigation and tabs', () => {
  it('navigates through every main app tab', async () => {
    render(<App />);
    expect(await screen.findByText(/Make your money/i)).toBeInTheDocument();
    const nav = within(document.querySelector('.bottom-nav') as HTMLElement);

    fireEvent.click(nav.getByRole('button', { name:/Transactions/i }));
    expect(screen.getByRole('heading', { name:'Transactions' })).toBeInTheDocument();

    fireEvent.click(nav.getByRole('button', { name:/Review/i }));
    expect(screen.getByRole('heading', { name:/Review Inbox/i })).toBeInTheDocument();

    fireEvent.click(nav.getByRole('button', { name:/Friends/i }));
    expect(screen.getByRole('heading', { name:'Friends' })).toBeInTheDocument();

    fireEvent.click(nav.getByRole('button', { name:/Categories/i }));
    expect(screen.getByRole('heading', { name:'Categories' })).toBeInTheDocument();

    fireEvent.click(nav.getByRole('button', { name:/Home/i }));
    expect(screen.getByText(/Make your money/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name:'Add transaction' }));
    expect(screen.getByRole('heading', { name:'Add expense' })).toBeInTheDocument();
  });

  it('filters and searches all transactions', async () => {
    render(<App />);
    await screen.findByText(/Make your money/i);
    fireEvent.click(within(document.querySelector('.bottom-nav') as HTMLElement).getByRole('button', { name:/Transactions/i }));
    expect(screen.getByText('October Salary')).toBeInTheDocument();
    expect(screen.getByText('TOIT')).toBeInTheDocument();

    const filters = screen.getByRole('tablist', { name:'Transaction filters' });
    fireEvent.click(within(filters).getByRole('tab', { name:'Income' }));
    expect(screen.getByText('October Salary')).toBeInTheDocument();
    expect(screen.queryByText('TOIT')).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole('tab', { name:'All' }));
    fireEvent.change(screen.getByLabelText('Search transactions'), { target:{ value:'toit' } });
    expect(screen.getByText('TOIT')).toBeInTheDocument();
    expect(screen.queryByText('October Salary')).not.toBeInTheDocument();
  });

  it('makes every transaction type tab functional', async () => {
    render(<App />); await screen.findByText(/Make your money/i); fireEvent.click(screen.getByRole('button', { name:'Add transaction' }));
    const tablist = screen.getByRole('tablist', { name:'Transaction type' });
    fireEvent.click(within(tablist).getByRole('tab', { name:'Income' })); expect(screen.getByRole('heading', { name:'Add income' })).toBeInTheDocument(); expect(screen.queryByText('Split with friends')).not.toBeInTheDocument();
    fireEvent.click(within(tablist).getByRole('tab', { name:'Transfer' })); expect(screen.getByRole('heading', { name:'Add transfer' })).toBeInTheDocument();
    fireEvent.click(within(tablist).getByRole('tab', { name:'Investment' })); expect(screen.getByRole('heading', { name:'Add investment' })).toBeInTheDocument();
    fireEvent.click(within(tablist).getByRole('tab', { name:'Expense' })); expect(screen.getByRole('heading', { name:'Add expense' })).toBeInTheDocument();
  });

  it('makes review filters functional', async () => {
    render(<App />); await screen.findByText(/Make your money/i); fireEvent.click(within(document.querySelector('.bottom-nav') as HTMLElement).getByRole('button', { name:/Review/i }));
    const filters = screen.getByRole('tablist', { name:'Review filters' });
    fireEvent.click(within(filters).getByRole('tab', { name:/Needs attention/i })); expect(screen.getByText('Bank Alert')).toBeInTheDocument(); expect(screen.queryByText('Swiggy')).not.toBeInTheDocument();
    fireEvent.click(within(filters).getByRole('tab', { name:/Duplicates/i })); expect(screen.getByText('No duplicates found')).toBeInTheDocument();
  });

  it('opens and submits the add-category form', async () => {
    render(<App />); await screen.findByText(/Make your money/i); fireEvent.click(within(document.querySelector('.bottom-nav') as HTMLElement).getByRole('button', { name:/Categories/i })); fireEvent.click(screen.getByRole('button', { name:/Add category/i }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Family'), { target:{ value:'Health' } }); fireEvent.click(screen.getByRole('button', { name:'Create category' }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/categories'),expect.objectContaining({ method:'POST' })));
  });
});
