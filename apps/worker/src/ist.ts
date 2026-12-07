// India Standard Time (UTC+05:30, no DST) is the app's calendar. occurred_at is stored as a UTC ISO string, so
// month/day buckets must shift it by +330 minutes before taking the prefix; a payment at 2026-11-30T19:30Z is a
// 1 December purchase in India. Use these helpers everywhere a date or month is derived from a timestamp.
export const IST_OFFSET_MINUTES = 330;
const IST_OFFSET_MS = IST_OFFSET_MINUTES * 60 * 1000;

/** SQL expression for the IST month (YYYY-MM) of a timestamp column, e.g. istMonthSql('t.occurred_at'). */
export const istMonthSql = (column: string) => `substr(datetime(${column}, '+${IST_OFFSET_MINUTES} minutes'), 1, 7)`;
/** SQL expression for the IST calendar date (YYYY-MM-DD) of a timestamp column. */
export const istDateSql = (column: string) => `substr(datetime(${column}, '+${IST_OFFSET_MINUTES} minutes'), 1, 10)`;

/** IST calendar date (YYYY-MM-DD) of an instant. */
export const istDate = (at: Date | string | number = new Date()) => new Date(new Date(at).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
/** IST month (YYYY-MM) of an instant. */
export const istMonth = (at: Date | string | number = new Date()) => istDate(at).slice(0, 7);
/** UTC ISO instant at which the IST calendar day YYYY-MM-DD begins (for half-open range comparisons). */
export const istDayStartUtc = (day: string) => new Date(Date.parse(`${day}T00:00:00+05:30`)).toISOString();
