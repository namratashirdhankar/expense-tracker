import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App, { normalizeTag } from './App';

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
  it('lists rules under Categories and deletes one',async()=>{withRuleRoutes([{id:'r1',merchantKey:'zomato',merchantName:'Zomato',category:{id:'travel',name:'Travel',icon:'✈️'},subcategory:{id:'cab',name:'Cab'}},{id:'r2',merchantKey:'uber',merchantName:'Uber',category:{id:'travel',name:'Travel'},subcategory:null}]);render(<App/>);await openTab('Categories');const list=await screen.findByRole('region',{name:'Merchant rules'});expect(await within(list).findByText('Zomato')).toBeInTheDocument();expect(within(list).getByText(/Travel › Cab/)).toBeInTheDocument();fireEvent.click(within(list).getByRole('button',{name:'Delete rule for Zomato'}));await waitFor(()=>expect(within(list).queryByText('Zomato')).not.toBeInTheDocument());expect(within(list).getByText('Uber')).toBeInTheDocument();});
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

  it('sends tags together with Auto, and keeps them when Auto is blocked',async()=>{withMatchRoute();await openAddForm();fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'50'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Chai'}});const input=screen.getByLabelText('Tags');fireEvent.change(input,{target:{value:'Goa Trip'}});fireEvent.keyDown(input,{key:'Enter'});await waitFor(()=>expect(screen.getByTestId('auto-category-hint')).toHaveTextContent('No rule matches'));fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));expect(await screen.findByRole('alert')).toHaveTextContent('No rule matches this description yet. Pick a category.');expect(posts()).toHaveLength(0);expect(screen.getByText('#goa-trip')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Zomato order'}});expect(await screen.findByText('✦ Zomato rule → Food / Dining')).toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));await waitFor(()=>expect(posts()).toHaveLength(1));expect(JSON.parse(posts()[0][1].body)).toMatchObject({autoCategory:true,categoryId:null,tags:['goa-trip'],description:'Zomato order'});await waitFor(()=>expect(screen.queryByText('#goa-trip')).not.toBeInTheDocument());});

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

  it('hides the Undo toast after 10 seconds',async()=>{withUndoRoutes();vi.useFakeTimers({shouldAdvanceTime:true});await applyToOthers();act(()=>{vi.advanceTimersByTime(9_000);});expect(screen.getByRole('status',{name:'Rule applied'})).toBeInTheDocument();act(()=>{vi.advanceTimersByTime(1_100);});expect(screen.queryByRole('status',{name:'Rule applied'})).not.toBeInTheDocument();expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('/undo'),expect.anything());});
});

describe('tags',()=>{
  // Adds tags to some transactions, a /tags usage list, a PUT /transactions/:id/tags route and dashboard top tags.
  function withTagRoutes(){
    const base=(fetch as any).getMockImplementation();
    const extraTags:Record<string,string[]>={t2:['goa-trip','friends'],'extra-0':['goa-trip']};
    (fetch as any).mockImplementation(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const url=String(input).split('?')[0]; const method=String(init?.method||'GET').toUpperCase();
      if(url.endsWith('/tags')&&method==='GET')return jsonResponse([{name:'goa-trip',count:2},{name:'friends',count:1}]);
      if(/\/transactions\/[^/]+\/tags$/.test(url)&&method==='PUT'){const id=url.split('/transactions/')[1].split('/tags')[0];extraTags[id]=JSON.parse(String(init?.body)).tags;return jsonResponse({ok:true,id,tags:extraTags[id]});}
      if((url.endsWith('/transactions')||url.endsWith('/review'))&&method==='GET'){const items=await (await base(input,init)).json();return jsonResponse(items.map((tx:any)=>({...tx,tags:extraTags[tx.id]||tx.tags||[]})));}
      if(url.endsWith('/dashboard')&&method==='GET'){const dashboard=await (await base(input,init)).json();return jsonResponse({...dashboard,topTags:[{name:'goa-trip',count:2,spent:900}]});}
      return base(input,init);
    });
  }

  it('normalizes tags like the Worker',()=>{expect(normalizeTag('  #Goa Trip ')).toBe('goa-trip');expect(normalizeTag('Q4 -- offsite!')).toBe('q4-offsite');expect(normalizeTag('#')).toBe('');expect(normalizeTag('a'.repeat(40))).toHaveLength(32);});

  it('adds tag chips with autocomplete on the Add form and sends them with the transaction',async()=>{withTagRoutes();render(<App/>);await screen.findByText(/Make your money/i);fireEvent.click(screen.getByRole('button',{name:'Add transaction'}));fireEvent.change(screen.getByLabelText('Amount'),{target:{value:'450'}});fireEvent.change(screen.getByLabelText('Description'),{target:{value:'Beach shack'}});fireEvent.change(screen.getByLabelText('Category'),{target:{value:'food'}});const input=screen.getByLabelText('Tags');
    fireEvent.change(input,{target:{value:'#Work Trip'}});fireEvent.keyDown(input,{key:'Enter'});expect(screen.getByText('#work-trip')).toBeInTheDocument();expect(input).toHaveValue('');
    fireEvent.change(input,{target:{value:'Work-trip,'}});expect(screen.getAllByText('#work-trip')).toHaveLength(1);
    fireEvent.change(input,{target:{value:'go'}});fireEvent.click(await screen.findByRole('button',{name:'Use tag goa-trip'}));expect(screen.getByText('#goa-trip')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Remove tag work-trip'}));expect(screen.queryByText('#work-trip')).not.toBeInTheDocument();
    fireEvent.change(input,{target:{value:'Birthday'}});fireEvent.blur(input);
    fireEvent.click(screen.getByRole('button',{name:'Save transaction'}));
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/transactions$/),expect.objectContaining({method:'POST',body:expect.stringContaining('"tags":["goa-trip","birthday"]')})));const body=JSON.parse((fetch as any).mock.calls.find(([url,init]:[string,RequestInit])=>String(url).endsWith('/transactions')&&init?.method==='POST')[1].body);expect(body).toMatchObject({categoryId:'food',subcategoryId:'dining'});expect(body.autoCategory).toBeUndefined();});

  it('saves tags from a Review card',async()=>{withTagRoutes();render(<App/>);await openTab('Review');const card=(await screen.findByText('Swiggy')).closest('.review-card') as HTMLElement;const input=within(card).getByLabelText('Tags for Swiggy');fireEvent.change(input,{target:{value:'Reimbursable'}});fireEvent.keyDown(input,{key:'Enter'});expect(within(card).getByText('#reimbursable')).toBeInTheDocument();
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/transactions/t3/tags'),expect.objectContaining({method:'PUT',body:JSON.stringify({tags:['reimbursable']})})));
    fireEvent.click(within(card).getByRole('button',{name:'Remove tag reimbursable'}));
    await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/transactions/t3/tags'),expect.objectContaining({method:'PUT',body:JSON.stringify({tags:[]})})));});

  it('shows tags on transactions, filters by a tapped tag or the tag select, and exports the filtered tag',async()=>{withTagRoutes();render(<App/>);await openTab('Transactions');const toit=(await screen.findByText('TOIT')).closest('.transaction-card') as HTMLElement;expect(within(toit).getByText('#friends')).toBeInTheDocument();
    fireEvent.click(within(toit).getByRole('button',{name:'Filter by tag goa-trip'}));
    expect(screen.getByLabelText('Filter by tag')).toHaveValue('goa-trip');expect(screen.getByText('TOIT')).toBeInTheDocument();expect(screen.getByText('Merchant 0')).toBeInTheDocument();expect(screen.queryByText('Employer')).not.toBeInTheDocument();expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
    expect(screen.getByRole('link',{name:/Export CSV/i})).toHaveAttribute('href',expect.stringContaining('/transactions/export.csv?tag=goa-trip'));
    fireEvent.change(screen.getByLabelText('Filter by tag'),{target:{value:'friends'}});expect(screen.queryByText('Merchant 0')).not.toBeInTheDocument();expect(screen.getByText('TOIT')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:'Clear tag filter'}));expect(screen.getByText('Employer')).toBeInTheDocument();});

  it('opens Transactions filtered by a tag from the Home top tags',async()=>{withTagRoutes();render(<App/>);const top=await screen.findByRole('region',{name:'Top tags'});expect(within(top).getByText('₹900')).toBeInTheDocument();fireEvent.click(within(top).getByRole('button',{name:'Show transactions tagged goa-trip'}));expect(await screen.findByLabelText('Filter by tag')).toHaveValue('goa-trip');expect(screen.queryByText('Employer')).not.toBeInTheDocument();});
});
