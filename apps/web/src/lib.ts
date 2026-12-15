// Shared helpers for the web app: API access and display formatting.
const API = import.meta.env.VITE_API_URL ?? '.';
export const apiUrl = (path:string) => API === '.' ? `.${path}` : `${API.replace(/\/$/, '')}${path}`;

export async function requestJson<T>(path:string, init?:RequestInit):Promise<T> {
  const response = await fetch(apiUrl(path), { cache:'no-store', ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as any)?.error || `Request failed (${response.status})`);
  return body as T;
}

export const jsonInit = (method:string, body:unknown):RequestInit => ({ method, headers:{'content-type':'application/json'}, body:JSON.stringify(body) });

const wholeRupees = new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', maximumFractionDigits:0 });
const withPaise = new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', minimumFractionDigits:2, maximumFractionDigits:2 });
/** ₹1,240 for whole amounts, ₹1,240.50 when there are paise (amounts are never silently rounded). */
export const money = (value:number) => {
  const amount = Math.round((Number(value) || 0) * 100) / 100;
  return (Number.isInteger(amount) ? wholeRupees : withPaise).format(amount);
};
/** Whole rupees with Indian grouping for small tiles: ₹1,240 · ₹98,450 · ₹1.2L · ₹3.4Cr. Show money() in a title/aria-label. */
export const compactMoney = (value:number) => {
  const amount = Number(value) || 0;
  const abs = Math.abs(amount); const sign = amount < 0 ? '-' : '';
  const scaled = (n:number, unit:string) => `${sign}₹${(Math.floor(n * 10) / 10).toLocaleString('en-IN', { maximumFractionDigits:1 })}${unit}`;
  if (abs >= 1e7) return scaled(abs / 1e7, 'Cr');
  if (abs >= 1e5) return scaled(abs / 1e5, 'L');
  return wholeRupees.format(Math.round(amount));
};
export const dateLabel = (value:string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric' }).format(date);
};

/** "12 Oct 2026, 4:05 pm IST": date and time in India time (chat confirmations). */
export const dateTimeLabel = (value:string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  // Built from parts so every browser and ICU version prints the same "7 Dec 2026, 1:30 am IST".
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric', hour:'numeric', minute:'2-digit', hour12:true, timeZone:'Asia/Kolkata' })
    .formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute} ${String(parts.dayPeriod || '').toLowerCase()} IST`;
};

/** "2026-10" for the given instant in India time (the app's month boundary). */
export const istMonth = (value:string|number|Date = new Date()) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() + 330 * 60_000).toISOString().slice(0, 7);
};

/** Parses a user-typed amount ("1,200.50", "₹ 300"). Returns NaN when it is not a number. */
export const parseAmount = (value:string) => {
  const clean = value.replace(/[₹,\s]/g, '');
  return clean === '' || !/^\d*\.?\d{0,2}$/.test(clean) ? NaN : Number(clean);
};
