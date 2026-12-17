import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { resetTagStore } from './Tags';
import App from './App';

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
  text: () => Promise.resolve(JSON.stringify(body)),
} as Response);

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

beforeEach(() => {
  const bootstrap:any = {
    user:{name:'Namrata',email:'namrata@example.com'},
    categories:[
      {id:'food',name:'Food',icon:'🍔',kind:'expense',subcategories:[{id:'dining',name:'Dining'},{id:'delivery',name:'Delivery'}]},
      {id:'travel',name:'Travel',icon:'✈️',kind:'expense',subcategories:[{id:'cab',name:'Cab'}]},
      {id:'salary',name:'Salary',icon:'💼',kind:'income',subcategories:[{id:'salary-sub',name:'Salary'}]},
    ],
    friends:[
      {id:'s',name:'Shashank',phone:'+919900000001',owed:800,owes:0,balance:800},
      {id:'o',name:'Om',phone:'+919900000002',owed:0,owes:400,balance:-400},
      {id:'p',name:'Priya',phone:null,owed:300,owes:0,balance:300},
    ],
    accounts:[{id:'hdfc',name:'HDFC Diners',maskedId:'•••• 4821'},{id:'axis',name:'Axis Bank',maskedId:'•••• 9012'}],
    gmail:{lastSyncAt:'2026-10-12T12:00:00Z',gmailConnectedAt:'2026-10-11T12:00:00Z'},
  };
  let dashboard={income:203000,expenses:58420,investments:40000,saved:104580,receivable:1100,payable:400,pending:2,budget:80000,budgetUsedPercent:73};
  let review:any[]=[
    {id:'t3',merchant:'Swiggy',description:'Swiggy',amount:1240,type:'EXPENSE',reviewStatus:'PENDING',occurredAt:'2026-10-05T12:00:00Z',category:{id:'food',name:'Food',icon:'🍔'},subcategory:{id:'delivery',name:'Delivery'},account:{name:'HDFC Diners'},splits:[],importedMessage:{confidence:'high'}},
    {id:'t4',merchant:'Bank Alert',description:'Unknown merchant',amount:900,type:'EXPENSE',reviewStatus:'PENDING',occurredAt:'2026-10-05T11:00:00Z',category:{id:'food',name:'Food',icon:'🍔'},subcategory:{id:'dining',name:'Dining'},account:{name:'HDFC Diners'},splits:[],importedMessage:{confidence:'medium'}},
  ];
  let transactions:any[]=[
    {id:'t1',amount:203000,type:'INCOME',reviewStatus:'APPROVED',description:'October Salary',merchant:'Employer',occurredAt:'2026-10-01T09:00:00Z',category:{id:'salary',name:'Salary',icon:'💼'},subcategory:{id:'salary-sub',name:'Salary'},splits:[]},
    {id:'t2',amount:2400,type:'FRIEND_EXPENSE',reviewStatus:'APPROVED',description:'Dinner at Toit',merchant:'TOIT',occurredAt:'2026-10-04T14:00:00Z',category:{id:'food',name:'Food',icon:'🍔'},subcategory:{id:'dining',name:'Dining'},account:{id:'hdfc',name:'HDFC Diners',maskedId:'•••• 4821'},splits:[{id:'s1',label:'Me',amount:800,isUser:true},{id:'s2',label:'Shashank',amount:800,isUser:false,friendId:'s'}]},
    ...review,
  ];
  for(let i=0;i<12;i++) transactions.push({id:`extra-${i}`,amount:100+i,type:'EXPENSE',reviewStatus:'APPROVED',description:`Extra ${i}`,merchant:`Merchant ${i}`,occurredAt:`2026-09-${String(i+1).padStart(2,'0')}T10:00:00Z`,category:{id:'food',name:'Food'},splits:[]});
  let synced=false;

  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    const raw=String(input); const url=raw.split('?')[0]; const method=String(init?.method||'GET').toUpperCase();
    if(url.endsWith('/bootstrap')&&method==='GET')return jsonResponse(bootstrap);
    if(url.endsWith('/dashboard')&&method==='GET')return jsonResponse(dashboard);
    if(url.endsWith('/review')&&method==='GET')return jsonResponse(review);
    if(url.endsWith('/transactions')&&method==='GET')return jsonResponse(transactions);
    if(url.endsWith('/transactions/t3/email')&&method==='GET')return jsonResponse({subject:'A payment was made using your Credit Card',from:'HDFC Bank <alerts@hdfcbank.bank.in>',date:'2026-10-05T12:00:00Z',text:'Rs.1240.00 has been debited from your HDFC Bank Credit Card ending 1234 towards SWIGGY on 05 Oct'});
    if(url.includes('/review/')&&url.endsWith('/category')&&method==='PATCH'){const id=url.split('/review/')[1].split('/category')[0];const body=JSON.parse(String(init?.body||'{}'));const category=bootstrap.categories.find((c:any)=>c.id===body.categoryId);const sub=category?.subcategories.find((s:any)=>s.id===body.subcategoryId);review=review.map(tx=>tx.id===id?{...tx,category:category?{id:category.id,name:category.name,icon:category.icon}:null,subcategory:sub?{id:sub.id,name:sub.name}:null}:tx);transactions=transactions.map(tx=>tx.id===id?{...tx,category:category?{id:category.id,name:category.name,icon:category.icon}:null,subcategory:sub?{id:sub.id,name:sub.name}:null}:tx);return jsonResponse({ok:true});}
    if(url.includes('/review/')&&url.endsWith('/approve')&&method==='PATCH'){const id=url.split('/review/')[1].split('/approve')[0];review=review.filter(tx=>tx.id!==id);transactions=transactions.map(tx=>tx.id===id?{...tx,reviewStatus:'APPROVED'}:tx);dashboard={...dashboard,pending:Math.max(0,dashboard.pending-1)};return jsonResponse({ok:true});}
    if(url.endsWith('/gmail/sync')&&method==='POST'){if(!synced){synced=true;const imported={id:'t5',merchant:'Cafe',description:'Cafe',amount:450,type:'EXPENSE',reviewStatus:'PENDING',occurredAt:'2026-10-06T12:00:00Z',category:{id:'food',name:'Food'},splits:[],importedMessage:{confidence:'high'}};review=[imported,...review];transactions=[imported,...transactions];dashboard={...dashboard,pending:dashboard.pending+1};return jsonResponse({imported:1});}return jsonResponse({imported:0,duplicates:1});}
    if(url.endsWith('/settings/monthly-spending-limit')&&method==='PATCH'){const body=JSON.parse(String(init?.body||'{}'));dashboard={...dashboard,budget:Number(body.monthlySpendingLimit)};return jsonResponse({monthlySpendingLimit:Number(body.monthlySpendingLimit)});}
    if(url.endsWith('/transactions')&&method==='POST'){const body=JSON.parse(String(init?.body||'{}'));const tx:any={id:`new-${Date.now()}`,amount:Number(body.amount),type:body.split?.length?'FRIEND_EXPENSE':body.type,reviewStatus:'APPROVED',description:body.description,occurredAt:'2026-10-12T12:00:00Z',category:body.categoryId?{id:body.categoryId,name:'Food'}:null,account:body.accountId?{id:body.accountId,name:body.accountId==='axis'?'Axis Bank':'HDFC Diners'}:null,transferAccount:body.transferAccountId?{id:body.transferAccountId,name:'Axis Bank'}:null,paidByFriendId:body.paidByFriendId||null,payer:body.paidByFriendId?{id:body.paidByFriendId,name:bootstrap.friends.find((f:any)=>f.id===body.paidByFriendId)?.name}:null,splits:body.split||[]};transactions=[tx,...transactions];return jsonResponse(tx,201);}
    if(url.endsWith('/categories')&&method==='POST'){const body=JSON.parse(String(init?.body||'{}'));const category={id:'c-new',name:body.name,kind:'expense',monthlyLimit:body.monthlyLimit,subcategories:[]};bootstrap.categories.push(category);return jsonResponse(category,201);}
    if(url.endsWith('/friends')&&method==='POST'){const body=JSON.parse(String(init?.body||'{}'));const friend={id:'friend-new',name:body.name,phone:body.phone,email:body.email,owed:0,owes:0,balance:0};bootstrap.friends.push(friend);return jsonResponse(friend,201);}
    if(url.includes('/friends/')&&method==='PATCH'){const id=url.split('/friends/')[1];const body=JSON.parse(String(init?.body||'{}'));bootstrap.friends=bootstrap.friends.map((f:any)=>f.id===id?{...f,...body}:f);return jsonResponse(bootstrap.friends.find((f:any)=>f.id===id));}
    return jsonResponse({});
  }));
});

async function openTab(name:string){const nav=within(await screen.findByRole('navigation',{name:'Main navigation'}));fireEvent.click(nav.getByRole('button',{name:new RegExp(name,'i')}));}

describe('ExpensePilot full app flows',()=>{
  it('shows the original bank email for an imported Review item',async()=>{render(<App/>);await openTab('Review');const buttons=await screen.findAllByRole('button',{name:'View email'});fireEvent.click(buttons[0]);expect(await screen.findByText(/towards SWIGGY on 05 Oct/)).toBeInTheDocument();expect(screen.getByRole('region',{name:'Original bank email'})).toHaveTextContent('A payment was made using your Credit Card');fireEvent.click(screen.getByRole('button',{name:'Hide email'}));expect(screen.queryByRole('region',{name:'Original bank email'})).not.toBeInTheDocument();});
  it('navigates through all tabs without dummy data',async()=>{render(<App/>);expect(await screen.findByText(/Make your money/i)).toBeInTheDocument();for(const tab of ['Transactions','Review','Friends','Categories','Home']){await openTab(tab);}fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));expect(screen.getByRole('heading',{name:'Add expense'})).toBeInTheDocument();});
  it('tags and approves an imported bank transaction without losing it',async()=>{render(<App/>);await openTab('Review');const card=screen.getByText('Swiggy').closest('.review-card') as HTMLElement;fireEvent.click(within(card).getByRole('button',{name:/Travel/i}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/review/t3/category'),expect.objectContaining({method:'PATCH'})));fireEvent.click(within(card).getByRole('button',{name:'Approve'}));await waitFor(()=>expect(screen.queryByText('Swiggy')).not.toBeInTheDocument());await openTab('Transactions');expect(screen.getByText('Swiggy')).toBeInTheDocument();});
  it('syncs Gmail and refreshes Review without duplicating the next sync',async()=>{render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:/Sync bank transactions/i}));await waitFor(()=>expect(screen.getByText(/1 new transaction added/i)).toBeInTheDocument());await openTab('Review');expect(await screen.findByText('Cafe')).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:/Sync bank transactions/i}));await waitFor(()=>expect(screen.getByText(/No new bank transactions/i)).toBeInTheDocument());});
  it('creates equal and unequal friend splits with any selected friends',async()=>{render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'900'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Dinner'}});fireEvent.click(screen.getByLabelText('Split with friends'));fireEvent.click(screen.getByLabelText('Include Shashank'));fireEvent.click(screen.getByLabelText('Include Priya'));expect(screen.getAllByText('₹300',{exact:true})).toHaveLength(3);fireEvent.click(screen.getByRole('button',{name:'Split unequally'}));fireEvent.change(screen.getByLabelText('My split amount'),{target:{value:'200'}});fireEvent.change(screen.getByLabelText('Split amount for Shashank'),{target:{value:'300'}});fireEvent.change(screen.getByLabelText('Split amount for Priya'),{target:{value:'400'}});fireEvent.change(screen.getByLabelText('Who paid'),{target:{value:'s'}});fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/transactions'),expect.objectContaining({method:'POST',body:expect.stringContaining('"paidByFriendId":"s"')})));});
  it('requires two different accounts and saves a transfer',async()=>{render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));fireEvent.click(screen.getByRole('tab',{name:'Transfer'}));fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'5000'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Move money'}});fireEvent.change(screen.getByLabelText('From account'),{target:{value:'hdfc'}});fireEvent.change(screen.getByLabelText('To account'),{target:{value:'axis'}});fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/transactions'),expect.objectContaining({body:expect.stringContaining('"transferAccountId":"axis"')})));});
  it('shows friend payable/receivable and reminder links',async()=>{render(<App/>);await openTab('Friends');expect(screen.getAllByText(/You are owed/).length).toBeGreaterThan(0);expect(screen.getAllByText(/You owe/).length).toBeGreaterThan(0);expect(screen.getByRole('link',{name:/Remind Shashank on WhatsApp/i})).toHaveAttribute('href',expect.stringContaining('wa.me'));expect(screen.getByRole('link',{name:/Remind Shashank by SMS/i})).toHaveAttribute('href',expect.stringContaining('sms:'));expect(screen.getAllByText('₹400').length).toBeGreaterThan(0);});
  it('adds a friend with contact details',async()=>{render(<App/>);await openTab('Friends');fireEvent.click(screen.getByRole('button',{name:/Add friend/i}));fireEvent.change(screen.getByLabelText('Friend name'),{target:{value:'Asha'}});fireEvent.change(screen.getByLabelText('Friend phone'),{target:{value:'+919999999999'}});fireEvent.click(screen.getByRole('button',{name:'Save friend'}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/friends'),expect.objectContaining({method:'POST'})));});
  it('paginates, searches, sorts and exposes CSV export',async()=>{render(<App/>);await openTab('Transactions');expect(screen.getByLabelText('Sort transactions')).toBeInTheDocument();expect(screen.getByText(/Page 1 of/)).toBeInTheDocument();expect(screen.getByRole('link',{name:/Export CSV/i})).toHaveAttribute('href',expect.stringContaining('/transactions/export.csv'));fireEvent.change(screen.getByLabelText('Search transactions'),{target:{value:'Employer'}});expect(screen.getByText('Employer')).toBeInTheDocument();});
  it('saves monthly limit and creates categories',async()=>{render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Edit limit'}));fireEvent.change(screen.getByLabelText('Monthly spending limit'),{target:{value:'60000'}});fireEvent.click(screen.getByRole('button',{name:'Save'}));await waitFor(()=>expect(screen.getByText('₹60,000')).toBeInTheDocument());await openTab('Categories');fireEvent.click(screen.getByRole('button',{name:/Add category/i}));fireEvent.change(screen.getByPlaceholderText('e.g. Family'),{target:{value:'Health'}});fireEvent.click(screen.getByRole('button',{name:'Create category'}));expect(await screen.findByText('Health')).toBeInTheDocument();});
});

describe('merchant rules',()=>{
  function withRuleRoutes(rules:any[]){
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input).split('?')[0]; const method=String(init?.method||'GET').toUpperCase();
      if(url.endsWith('/review/t3/category')&&method==='PATCH'){await base(input,init);return jsonResponse({ok:true,rule:{id:'r1',merchantKey:'swiggy',merchantName:'Swiggy',others:{count:2,pending:1,approved:1}}});}
      if(url.endsWith('/merchant-rules/r1/apply')&&method==='POST')return jsonResponse({ok:true,updated:2});
      if(url.endsWith('/merchant-rules')&&method==='GET')return jsonResponse(rules);
      if(url.includes('/merchant-rules/')&&method==='DELETE'){const id=url.split('/merchant-rules/')[1];rules=rules.filter(r=>r.id!==id);return jsonResponse({ok:true});}
      return base(input,init);
    });
  }
  it('asks to apply a recategorization to other transactions of the merchant',async()=>{withRuleRoutes([]);render(<App/>);await openTab('Review');const card=screen.getByText('Swiggy').closest('.review-card') as HTMLElement;fireEvent.click(within(card).getByRole('button',{name:/Travel/i}));const prompt=await screen.findByRole('dialog',{name:'Apply merchant rule'});expect(prompt).toHaveTextContent('Apply to 2 other Swiggy transactions?');expect(prompt).toHaveTextContent('Travel');expect(prompt).toHaveTextContent('1 pending, 1 already approved');fireEvent.click(within(prompt).getByRole('button',{name:'Yes, apply'}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/merchant-rules/r1/apply'),expect.objectContaining({method:'POST'})));expect(await screen.findByText('Updated 2 other Swiggy transactions.')).toBeInTheDocument();expect(screen.queryByRole('dialog',{name:'Apply merchant rule'})).not.toBeInTheDocument();});
  it('"No" keeps the rule without touching other transactions',async()=>{withRuleRoutes([]);render(<App/>);await openTab('Review');const card=screen.getByText('Swiggy').closest('.review-card') as HTMLElement;fireEvent.click(within(card).getByRole('button',{name:/Travel/i}));const prompt=await screen.findByRole('dialog',{name:'Apply merchant rule'});fireEvent.click(within(prompt).getByRole('button',{name:'No'}));expect(screen.queryByRole('dialog',{name:'Apply merchant rule'})).not.toBeInTheDocument();expect(screen.getByText(/Rule saved/)).toBeInTheDocument();expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/apply'),expect.anything());});
  it('lists rules under Categories and deletes one',async()=>{withRuleRoutes([{id:'r1',merchantKey:'zomato',merchantName:'Zomato',category:{id:'travel',name:'Travel',icon:'✈️'},subcategory:{id:'cab',name:'Cab'}},{id:'r2',merchantKey:'uber',merchantName:'Uber',category:{id:'travel',name:'Travel'},subcategory:null}]);render(<App/>);await openTab('Categories');const list=await screen.findByRole('region',{name:'Merchant rules'});expect(await within(list).findByText('Zomato')).toBeInTheDocument();expect(within(list).getByText(/Travel › Cab/)).toBeInTheDocument();fireEvent.click(within(list).getByRole('button',{name:'Delete rule for Zomato'}));const dialog=screen.getByRole('alertdialog',{name:'Delete the Zomato rule?'});expect(within(list).getByText('Zomato')).toBeInTheDocument();fireEvent.click(within(dialog).getByRole('button',{name:'Delete rule'}));await waitFor(()=>expect(within(list).queryByText('Zomato')).not.toBeInTheDocument());expect(within(list).getByText('Uber')).toBeInTheDocument();});
  it('marks review items pre-filled by a rule',async()=>{const base=(fetch as any).getMockImplementation();(fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{const url=String(input).split('?')[0];if(url.endsWith('/review')){const items=await (await base(input,init)).json();return jsonResponse(items.map((tx:any)=>tx.id==='t3'?{...tx,categorySource:'rule'}:tx));}return base(input,init);});render(<App/>);await openTab('Review');const card=(await screen.findByText('Swiggy')).closest('.review-card') as HTMLElement;expect(within(card).getByText(/From your rule/)).toBeInTheDocument();expect(within(card).getByRole('button',{name:'Approve'})).toBeEnabled();});
});

describe('Add form: Auto (from your rules)',()=>{
  function withMatchRoute(){
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const raw=String(input);
      if(raw.includes('/merchant-rules/match')){const text=new URL(raw,'https://x').searchParams.get('text')||'';return jsonResponse(/zomato/i.test(text)?{merchantKey:'zomato',match:{ruleId:'r1',merchantName:'Zomato',category:{id:'food',name:'Food',icon:'🍔'},subcategory:{id:'dining',name:'Dining'}}}:{merchantKey:text.toLowerCase(),match:null});}
      return base(input,init);
    });
  }
  const posts=()=>(fetch as any).mock.calls.filter(([url,init]:[string,RequestInit])=>String(url).endsWith('/transactions')&&init?.method==='POST');
  async function openAddForm(){render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));}

  it('defaults to Auto and blocks saving when no rule matches',async()=>{withMatchRoute();await openAddForm();expect(screen.getByLabelText('Category')).toHaveValue('__auto__');expect(screen.getByRole('option',{name:'✦ Auto (from your rules)'})).toBeInTheDocument();fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'50'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Chai'}});await waitFor(()=>expect(screen.getByTestId('auto-category-hint')).toHaveTextContent('No rule matches this description yet. Pick a category.'));fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));expect(await screen.findByRole('alert')).toHaveTextContent('No rule matches this description yet. Pick a category.');expect(posts()).toHaveLength(0);
    // Picking a category explicitly saves as before.
    fireEvent.change(screen.getByLabelText('Category'),{target:{value:'travel'}});expect(screen.queryByRole('alert')).not.toBeInTheDocument();expect(screen.queryByTestId('auto-category-hint')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));await waitFor(()=>expect(posts()).toHaveLength(1));const body=JSON.parse(posts()[0][1].body);expect(body).toMatchObject({categoryId:'travel',subcategoryId:'cab',description:'Chai'});expect(body.autoCategory).toBeUndefined();});

  it('shows which rule applies and saves with Auto',async()=>{withMatchRoute();await openAddForm();fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'300'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Zomato order'}});expect(await screen.findByText('✦ Zomato rule → Food / Dining')).toBeInTheDocument();expect(screen.getByLabelText('Subcategory')).toBeDisabled();expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/merchant-rules/match?text=Zomato%20order&type=EXPENSE'),expect.anything());fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));await waitFor(()=>expect(posts()).toHaveLength(1));expect(JSON.parse(posts()[0][1].body)).toMatchObject({autoCategory:true,categoryId:null,subcategoryId:null,description:'Zomato order',type:'EXPENSE'});});

  it('offers Auto only where expense rules apply',async()=>{withMatchRoute();await openAddForm();fireEvent.click(screen.getByRole('tab',{name:'Income'}));await waitFor(()=>expect(screen.getByLabelText('Category')).toHaveValue('salary'));expect(screen.queryByRole('option',{name:'✦ Auto (from your rules)'})).not.toBeInTheDocument();fireEvent.click(screen.getByRole('tab',{name:'Transfer'}));expect(screen.queryByLabelText('Category')).not.toBeInTheDocument();fireEvent.click(screen.getByRole('tab',{name:'Investment'}));await waitFor(()=>expect(screen.getByLabelText('Category')).toHaveValue('__auto__'));});
});

describe('undo "apply to others"',()=>{
  function withUndoRoutes(){
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input).split('?')[0]; const method=String(init?.method||'GET').toUpperCase();
      if(url.endsWith('/review/t3/category')&&method==='PATCH'){await base(input,init);return jsonResponse({ok:true,rule:{id:'r1',merchantKey:'swiggy',merchantName:'Swiggy',others:{count:2,pending:1,approved:1}}});}
      if(url.endsWith('/merchant-rules/r1/apply')&&method==='POST')return jsonResponse({ok:true,updated:2,applicationId:'app1'});
      if(url.endsWith('/merchant-rules/applications/app1/undo')&&method==='POST')return jsonResponse({ok:true,restored:1,skipped:1,alreadyUndone:false});
      return base(input,init);
    });
  }
  async function applyToOthers(){render(<App/>);await openTab('Review');const card=screen.getByText('Swiggy').closest('.review-card') as HTMLElement;fireEvent.click(within(card).getByRole('button',{name:/Travel/i}));const prompt=await screen.findByRole('dialog',{name:'Apply merchant rule'});fireEvent.click(within(prompt).getByRole('button',{name:'Yes, apply'}));return screen.findByRole('status',{name:'Rule applied'});}

  it('shows an Undo toast and restores the other transactions',async()=>{withUndoRoutes();const toast=await applyToOthers();expect(toast).toHaveTextContent('Updated 2 other Swiggy transactions.');fireEvent.click(within(toast).getByRole('button',{name:'Undo'}));await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/merchant-rules/applications/app1/undo'),expect.objectContaining({method:'POST'})));expect(await screen.findByText('Undone. Restored 1 transaction. 1 transaction changed since then was left as it is.')).toBeInTheDocument();expect(screen.queryByRole('status',{name:'Rule applied'})).not.toBeInTheDocument();});

  it('hides the Undo toast after 10 seconds',async()=>{withUndoRoutes();vi.useFakeTimers({shouldAdvanceTime:true});await applyToOthers();
    // Async timer advances also flush the React updates the timeout triggers, so this does not depend on runner speed.
    await act(async()=>{await vi.advanceTimersByTimeAsync(9_000);});expect(screen.getByRole('status',{name:'Rule applied'})).toBeInTheDocument();
    await act(async()=>{await vi.advanceTimersByTimeAsync(1_500);});expect(screen.queryByRole('status',{name:'Rule applied'})).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/undo'),expect.anything());});
});

describe('user features: settlements, budgets, account, validation',()=>{
  function withFeatureRoutes(opts:{budgets?:any[]}={}){
    const base=(fetch as any).getMockImplementation();
    const calls:{method:string;url:string;body:any}[]=[];
    let settlements:any[]=[{id:'old',amount:200,direction:'received',note:'Cash',settledAt:'2026-10-02T10:00:00Z'}];
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input).split('?')[0]; const method=String(init?.method||'GET').toUpperCase();
      const body=init?.body?JSON.parse(String(init.body)):undefined; calls.push({method,url,body});
      if(url.endsWith('/budgets')&&method==='GET')return jsonResponse({month:'2026-10',budgets:opts.budgets||[]});
      if(url.endsWith('/friends/s/settlements')&&method==='GET')return jsonResponse({friend:{id:'s',name:'Shashank',balance:800},settlements});
      if(url.endsWith('/friends/s/settlements')&&method==='POST'){const settlement={id:'new',amount:body.amount,direction:'received',note:body.note,settledAt:'2026-10-12T10:00:00Z'};settlements=[settlement,...settlements];return jsonResponse({settlement,balance:800-body.amount},201);}
      if(url.endsWith('/friends/s/settlements/new')&&method==='DELETE'){settlements=settlements.filter(s=>s.id!=='new');return jsonResponse({ok:true,balance:800});}
      if(url.includes('/categories/')&&url.endsWith('/budget')&&method==='PATCH')return jsonResponse({id:url.split('/categories/')[1].split('/')[0],monthlyLimit:body.monthlyLimit});
      if(url.endsWith('/account')&&method==='DELETE')return body?.confirm==='DELETE'?jsonResponse({ok:true}):jsonResponse({error:'Type DELETE'},400);
      return base(input,init);
    });
    return calls;
  }

  it('settles part of a friend balance with validation, shows history, and undoes from the toast',async()=>{
    const calls=withFeatureRoutes();render(<App/>);await openTab('Friends');
    fireEvent.click(screen.getByRole('button',{name:'Settle up with Shashank'}));
    const form=screen.getByRole('form',{name:'Settle up with Shashank'});const amount=within(form).getByLabelText('Amount settled');
    expect(amount).toHaveValue('800');
    fireEvent.change(amount,{target:{value:'900'}});fireEvent.click(within(form).getByRole('button',{name:'Record settlement'}));
    expect(within(form).getByRole('alert')).toHaveTextContent('more than the ₹800 outstanding');expect(amount).toHaveAttribute('aria-invalid','true');
    expect(calls.some(c=>c.method==='POST'&&c.url.endsWith('/settlements'))).toBe(false);
    fireEvent.change(amount,{target:{value:'300'}});fireEvent.change(within(form).getByLabelText('Settlement note'),{target:{value:'UPI'}});
    fireEvent.click(within(form).getByRole('button',{name:'Record settlement'}));
    const toast=await screen.findByRole('status',{name:'Settlement recorded'});expect(toast).toHaveTextContent('Recorded ₹300 from Shashank.');
    expect(calls.find(c=>c.method==='POST'&&c.url.endsWith('/friends/s/settlements'))?.body).toEqual({amount:300,note:'UPI'});
    fireEvent.click(screen.getByRole('button',{name:'Settlement history with Shashank'}));
    const history=await screen.findByRole('region',{name:'Settlement history with Shashank'});
    expect(await within(history).findByText('₹300')).toBeInTheDocument();expect(within(history).getByText(/Shashank paid you · Cash/)).toBeInTheDocument();
    fireEvent.click(within(toast).getByRole('button',{name:'Undo'}));
    await waitFor(()=>expect(calls.some(c=>c.method==='DELETE'&&c.url.endsWith('/friends/s/settlements/new'))).toBe(true));
    await waitFor(()=>expect(screen.queryByRole('status',{name:'Settlement recorded'})).not.toBeInTheDocument());
    await waitFor(()=>expect(within(history).queryByText('₹300')).not.toBeInTheDocument());
  });

  it('shows category budgets with an over-budget warning on Home',async()=>{
    withFeatureRoutes({budgets:[{categoryId:'food',name:'Food',icon:'🍔',limit:1000,spent:1250.5,remaining:-250.5,percent:125,status:'over'},{categoryId:'travel',name:'Travel',icon:'✈️',limit:2000,spent:500,remaining:1500,percent:25,status:'ok'}]});
    render(<App/>);const card=await screen.findByRole('region',{name:'Category budgets'});
    expect(await within(card).findByRole('note')).toHaveTextContent('Over budget in Food by ₹250.50.');
    expect(within(card).getByRole('progressbar',{name:'Food budget used'})).toHaveAttribute('aria-valuenow','100');
    expect(within(card).getByRole('progressbar',{name:'Travel budget used'})).toHaveAttribute('aria-valuenow','25');
    expect(within(card).getByText('₹1,500 left · 25% used')).toBeInTheDocument();
  });

  it('offers to set a budget when there are none, and validates the budget amount',async()=>{
    const calls=withFeatureRoutes();render(<App/>);const card=await screen.findByRole('region',{name:'Category budgets'});
    fireEvent.click(await within(card).findByRole('button',{name:'Set a budget'}));
    expect(await screen.findByRole('heading',{name:'Categories'})).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Set budget for Food'}));
    const input=screen.getByLabelText('Monthly budget for Food');fireEvent.change(input,{target:{value:'abc'}});fireEvent.click(screen.getByRole('button',{name:'Save'}));
    expect(screen.getByText('Enter a budget greater than zero, like 5000.')).toBeInTheDocument();expect(input).toHaveAttribute('aria-invalid','true');
    fireEvent.change(input,{target:{value:'5,000'}});fireEvent.click(screen.getByRole('button',{name:'Save'}));
    await waitFor(()=>expect(calls.find(c=>c.method==='PATCH'&&c.url.endsWith('/categories/food/budget'))?.body).toEqual({monthlyLimit:5000}));
    expect(await screen.findByText('Budget saved: ₹5,000 a month.')).toBeInTheDocument();expect(screen.getByText(/subcategories · ₹5,000 a month/)).toBeInTheDocument();expect(screen.getByRole('button',{name:'Edit budget for Food'})).toBeInTheDocument();
    expect(screen.queryByRole('button',{name:/budget for Salary/})).not.toBeInTheDocument();
  });

  it('exports data and deletes the account only after typing DELETE',async()=>{
    const calls=withFeatureRoutes();render(<App/>);await screen.findByText(/Make your money/i);
    fireEvent.click(screen.getByRole('button',{name:'Account and data'}));
    expect(screen.getByRole('heading',{name:'Account & data'})).toBeInTheDocument();
    expect(screen.getByRole('link',{name:/Download JSON export/})).toHaveAttribute('href','./account/export.json');
    fireEvent.click(screen.getByRole('button',{name:/Delete my account/}));
    const dialog=screen.getByRole('alertdialog',{name:'Delete your account?'});const confirm=within(dialog).getByRole('button',{name:'Delete account'});
    expect(confirm).toBeDisabled();fireEvent.change(within(dialog).getByLabelText(/Type DELETE to confirm/),{target:{value:'delete'}});expect(confirm).toBeDisabled();
    fireEvent.keyDown(window,{key:'Escape'});expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls.some(c=>c.method==='DELETE')).toBe(false);
    fireEvent.click(screen.getByRole('button',{name:/Delete my account/}));
    const again=screen.getByRole('alertdialog',{name:'Delete your account?'});fireEvent.change(within(again).getByLabelText(/Type DELETE to confirm/),{target:{value:'DELETE'}});
    fireEvent.click(within(again).getByRole('button',{name:'Delete account'}));
    expect(await screen.findByText('Your account has been deleted')).toBeInTheDocument();
    expect(calls.find(c=>c.method==='DELETE'&&c.url.endsWith('/account'))?.body).toEqual({confirm:'DELETE'});
  });

  it('marks the invalid field on the Add form and clears it on edit',async()=>{
    withFeatureRoutes();render(<App/>);await screen.findByText(/Make your money/i);
    fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
    fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter an amount greater than zero');expect(screen.getByLabelText('Amount')).toHaveAttribute('aria-invalid','true');
    fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'120.50'}});expect(screen.queryByRole('alert')).not.toBeInTheDocument();expect(screen.getByLabelText('Amount')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByText('₹120.50')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a short description');expect(screen.getByLabelText('Description')).toHaveAttribute('aria-invalid','true');
  });

  it('shows a call to action when there are no transactions',async()=>{
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>String(input).split('?')[0].endsWith('/transactions')&&!init?.method?jsonResponse([]):base(input,init));
    render(<App/>);await openTab('Transactions');
    fireEvent.click(await screen.findByRole('button',{name:/Add your first transaction/}));
    expect(await screen.findByRole('heading',{name:'Add expense'})).toBeInTheDocument();
  });
});

describe('review fixes: Home month card, navigation, dialogs, notices',()=>{
  function override(routes:(url:string,method:string,init?:RequestInit)=>Promise<Response>|undefined){
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{const url=String(input).split('?')[0];const method=String(init?.method||'GET').toUpperCase();return (await routes(url,method,init))??base(input,init);});
  }
  const monthDashboard={income:900000,expenses:400000,investments:40000,saved:460000,receivable:1100,payable:400,pending:2,pendingCount:3,budget:80000,budgetUsedPercent:73,monthIncome:203000.5,monthExpenses:58420.75,monthSaved:144579.75};

  it('shows this month\'s approved figures (not all-time) with compact tiles and a link to waiting items',async()=>{
    override((url,method)=>url.endsWith('/dashboard')&&method==='GET'?jsonResponse(monthDashboard):undefined);
    render(<App/>);await screen.findByText(/Make your money/i);
    const income=await screen.findByRole('group',{name:'Income: ₹2,03,000.50'});expect(income).toHaveTextContent('₹2L');
    const spent=screen.getByRole('group',{name:'Spent: ₹58,420.75'});expect(spent).toHaveTextContent('₹58,421');expect(within(spent).getByTitle('₹58,420.75')).toBeInTheDocument();
    expect(screen.getByRole('group',{name:'Saved: ₹1,44,579.75'})).toHaveTextContent('₹1.4L');
    expect(screen.queryByRole('group',{name:/₹9,00,000/})).not.toBeInTheDocument();
    expect(screen.getByText(/Approved transactions only/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'3 waiting in Review'}));
    expect(await screen.findByRole('heading',{name:/Review Inbox/})).toBeInTheDocument();
  });

  it('falls back safely when the Worker sends no month fields',async()=>{
    render(<App/>);await screen.findByText(/Make your money/i);
    expect(screen.getByRole('group',{name:'Income: ₹2,03,000'})).toBeInTheDocument();
    expect(screen.getByRole('button',{name:'2 waiting in Review'})).toBeInTheDocument();
  });

  it('names the Review badge count and marks the current screen',async()=>{
    render(<App/>);const nav=within(await screen.findByRole('navigation',{name:'Main navigation'}));
    expect(nav.getByRole('button',{name:'Review, 2 waiting'})).toBeInTheDocument();
    expect(nav.getByRole('button',{name:'Home'})).toHaveAttribute('aria-current','page');
    fireEvent.click(screen.getByRole('button',{name:'Insights'}));
    expect(screen.getByRole('button',{name:'Insights'})).toHaveAttribute('aria-current','page');
    expect(nav.getByRole('button',{name:'Home'})).not.toHaveAttribute('aria-current');
  });

  it('moves focus to the new screen heading on tab change',async()=>{
    render(<App/>);await screen.findByText(/Make your money/i);
    await openTab('Friends');expect(screen.getByRole('heading',{level:1,name:'Friends'})).toHaveFocus();
    await openTab('Categories');expect(screen.getByRole('heading',{level:1,name:'Categories'})).toHaveFocus();
  });

  it('keeps Tab inside the confirm dialog and returns focus to the opener on Escape',async()=>{
    render(<App/>);await screen.findByText(/Make your money/i);
    fireEvent.click(screen.getByRole('button',{name:'Account and data'}));
    const opener=screen.getByRole('button',{name:/Delete my account/});opener.focus();fireEvent.click(opener);
    const dialog=screen.getByRole('alertdialog',{name:'Delete your account?'});const input=within(dialog).getByLabelText(/Type DELETE to confirm/);const cancel=within(dialog).getByRole('button',{name:'Cancel'});
    expect(input).toHaveFocus();
    cancel.focus();fireEvent.keyDown(window,{key:'Tab'});expect(input).toHaveFocus(); // the disabled confirm button is skipped
    fireEvent.keyDown(window,{key:'Tab',shiftKey:true});expect(cancel).toHaveFocus();
    fireEvent.keyDown(window,{key:'Escape'});expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button',{name:/Delete my account/})).toHaveFocus();
  });

  it('says so when a transaction saves but its tags do not',async()=>{
    override((url,method)=>/\/transactions\/[^/]+\/tags$/.test(url)&&method==='PUT'?jsonResponse({error:'nope'},500):undefined);
    render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));
    fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'50'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Snacks'}});fireEvent.change(screen.getByLabelText('Category'),{target:{value:'food'}});
    const tags=screen.getByLabelText('Tags (optional)');fireEvent.change(tags,{target:{value:'goa'}});fireEvent.keyDown(tags,{key:'Enter'});
    fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    expect(await screen.findByText("Saved, but tags couldn't be added — try again from the transaction list.")).toBeInTheDocument();
  });

  it('keeps the settlement Undo toast after leaving Friends',async()=>{
    let deleted=false;
    override((url,method)=>{
      if(url.endsWith('/friends/s/settlements')&&method==='POST')return jsonResponse({settlement:{id:'new',amount:800,direction:'received',note:null,settledAt:'2026-10-12T10:00:00Z'}},201);
      if(url.endsWith('/friends/s/settlements/new')&&method==='DELETE'){deleted=true;return jsonResponse({ok:true});}
      return undefined;
    });
    render(<App/>);await openTab('Friends');
    fireEvent.click(screen.getByRole('button',{name:'Settle up with Shashank'}));fireEvent.click(screen.getByRole('button',{name:'Record settlement'}));
    await screen.findByRole('status',{name:'Settlement recorded'});
    await openTab('Home');
    const toast=screen.getByRole('status',{name:'Settlement recorded'});fireEvent.click(within(toast).getByRole('button',{name:'Undo'}));
    await waitFor(()=>expect(deleted).toBe(true));expect(await screen.findByText('Settlement with Shashank undone.')).toBeInTheDocument();
  });

  it('shows a dismissible first-run checklist that ticks itself off',async()=>{
    try{localStorage.removeItem('expensepilot.firstRunChecklist.dismissed');}catch{}
    override((url,method)=>{
      if(url.endsWith('/bootstrap')&&method==='GET')return jsonResponse({user:{name:'New'},categories:[{id:'food',name:'Food',kind:'expense',subcategories:[{id:'d',name:'Dining'}]}],friends:[],accounts:[],gmail:null});
      if(url.endsWith('/dashboard')&&method==='GET')return jsonResponse({income:0,expenses:0,investments:0,saved:0,receivable:0,payable:0,pending:0,budget:null,budgetUsedPercent:0});
      if(url.endsWith('/review')&&method==='GET')return jsonResponse([]);
      if(url.endsWith('/transactions')&&method==='GET')return jsonResponse([]);
      return undefined;
    });
    render(<App/>);const card=await screen.findByRole('region',{name:'Get started'});
    expect(card).toHaveTextContent('0 of 4 done');expect(within(card).getByText('Set a monthly limit')).toBeInTheDocument();
    expect(screen.getByText('1 subcategory')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button',{name:'Set limit'}));expect(screen.getByLabelText('Monthly spending limit')).toBeInTheDocument();
    fireEvent.click(within(card).getByRole('button',{name:/Dismiss/}));expect(screen.queryByRole('region',{name:'Get started'})).not.toBeInTheDocument();
    cleanup();render(<App/>);await screen.findByText(/Make your money/i);expect(screen.queryByRole('region',{name:'Get started'})).not.toBeInTheDocument();
    try{localStorage.removeItem('expensepilot.firstRunChecklist.dismissed');}catch{}
  });
});

describe('formatting helpers',()=>{
  it('formats compact tile amounts and IST months',async()=>{
    const {compactMoney,istMonth,money}=await import('./lib');
    expect(compactMoney(1240.5)).toBe('₹1,241');expect(compactMoney(98450)).toBe('₹98,450');expect(compactMoney(125000)).toBe('₹1.2L');expect(compactMoney(34500000)).toBe('₹3.4Cr');expect(compactMoney(-500)).toBe('-₹500');
    expect(money(1240.5)).toBe('₹1,240.50');
    expect(istMonth('2026-10-31T19:00:00Z')).toBe('2026-11');expect(istMonth('2026-10-31T18:00:00Z')).toBe('2026-10');
  });
});

describe('top tags on Home',()=>{
  it('shows top tags and opens Transactions filtered by the tag',async()=>{
    const base=(fetch as any).getMockImplementation();
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input).split('?')[0];
      if(url.endsWith('/dashboard')){const dashboard=await (await base(input,init)).json();return jsonResponse({...dashboard,topTags:[{name:'goa-trip',count:2,spent:900}]});}
      if(url.endsWith('/tags')) return jsonResponse({tags:[{name:'goa-trip',count:2}],assignments:{}});
      return base(input,init);
    });
    resetTagStore();
    render(<App/>);
    const top=await screen.findByRole('region',{name:'Top tags'});
    expect(within(top).getByText('₹900')).toBeInTheDocument();
    fireEvent.click(within(top).getByRole('button',{name:'Show transactions tagged goa-trip'}));
    expect(await screen.findByLabelText('Filter by tag')).toHaveValue('goa-trip');
  });
});

