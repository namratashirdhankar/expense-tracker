// Merchant-name normalization for bank / UPI / card narrations.
//
// normalizeMerchant turns raw strings such as `UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl` or
// `POS 4242 SWIGGY BANGALORE` into a clean display name ("Zomato", "Swiggy") and a stable lowercase
// `key` used to match merchant rules. It is deliberately conservative: it only removes tokens it can
// recognise as payment-rail noise (channel prefixes, reference numbers, bank/IFSC codes, VPA domains,
// card digits, trailing city/country, company suffixes) and otherwise keeps the text as written.
// The raw string is always stored separately, so nothing is lost if normalization is imperfect.

export type NormalizedMerchant = { name: string; key: string };

// Payment channels and direction markers that start bank narrations.
const CHANNEL_TOKENS = new Set([
  'UPI', 'UPIOUT', 'UPIIN', 'UPI INTENT', 'IMPS', 'NEFT', 'RTGS', 'POS', 'ACH', 'NACH', 'ECS', 'ECOM', 'MMT', 'INB', 'NET', 'NETBANKING',
  'BIL', 'BILLPAY', 'ONL', 'CMS', 'IB', 'MB', 'TPT', 'FT', 'IFT', 'VPS', 'IPS', 'PCD', 'PUR', 'PURCHASE', 'TXN', 'TRF', 'TRANSFER',
  'DR', 'CR', 'D', 'C', 'P2A', 'P2M', 'P2P', 'DEBIT', 'CREDIT', 'CARD', 'DEBIT CARD', 'CREDIT CARD', 'PAYMENT', 'PAY', 'COLLECT',
  'REQ', 'REQUEST', 'NA', 'NULL', 'NONE', 'OTHERS', 'SENT USING PAYTM UPI', 'PAYMENT FROM PHONE', 'PAID VIA', 'UPI PAYMENT',
]);

// Common bank short codes (IFSC prefixes and abbreviations) that appear as separate narration segments.
const BANK_CODES = new Set([
  'YESB', 'HDFC', 'HDFCBANK', 'ICIC', 'ICICI', 'SBIN', 'SBI', 'UTIB', 'AXIS', 'KKBK', 'KOTAK', 'PUNB', 'PNB', 'BARB', 'BOB', 'IDFB',
  'IDFC', 'INDB', 'CNRB', 'UBIN', 'FDRL', 'PYTM', 'AIRP', 'IOBA', 'BKID', 'MAHB', 'CBIN', 'IBKL', 'RATN', 'AUBL', 'ESFB', 'JAKA',
  'SCBL', 'CITI', 'HSBC', 'DBSS', 'KARB', 'KVBL', 'TMBL', 'SIBL', 'CSBK', 'DLXB', 'IDIB', 'UCBA', 'PSIB', 'YES', 'YESBANK',
]);

// UPI gateway / PSP words that appear in merchant VPAs (`zomato.payu@hdfcbank`).
const VPA_NOISE = new Set(['payu', 'razorpay', 'rzp', 'paytm', 'paytmqr', 'ybl', 'axl', 'ibl', 'okaxis', 'okhdfcbank', 'okicici', 'oksbi', 'cashfree', 'billdesk', 'pinelabs', 'easebuzz', 'juspay', 'phonepe', 'gpay', 'bharatpe', 'mab', 'upi', 'pay', 'merchant', 'online']);

// Trailing location noise on card/POS narrations. Only removed from the end, and never if it would empty the name.
const LOCATIONS = new Set([
  'IN', 'IND', 'INDIA', 'BANGALORE', 'BENGALURU', 'BLR', 'MUMBAI', 'BOMBAY', 'DELHI', 'NEW DELHI', 'NEWDELHI', 'GURGAON', 'GURUGRAM',
  'NOIDA', 'PUNE', 'HYDERABAD', 'HYD', 'CHENNAI', 'KOLKATA', 'AHMEDABAD', 'JAIPUR', 'LUCKNOW', 'KOCHI', 'COCHIN', 'CHANDIGARH',
  'INDORE', 'NAGPUR', 'SURAT', 'THANE', 'NAVI MUMBAI', 'KA', 'MH', 'DL', 'HR', 'TN', 'TS', 'WB', 'GJ',
]);

const COMPANY_SUFFIXES = /(?:\s+(?:PVT|PRIVATE|LTD|LIMITED|LLP|INC|CO))+\.?$/i;
const KEEP_UPPER = new Set(['IRCTC', 'BPCL', 'HPCL', 'IOCL', 'KFC', 'LIC', 'ACT', 'BSNL', 'MTNL', 'DMART', 'IKEA', 'BMTC', 'BEST', 'ATM', 'EMI', 'SIP']);

const upper = (value: string) => value.trim().toUpperCase();
const isReference = (token: string) => {
  const t = token.replace(/\s+/g, '');
  if (/^\d{3,}$/.test(t)) return true; // UTR / RRN / card digits / phone numbers
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(t)) return true; // IFSC code
  if (/^(?:X|\*)+\d{2,}$/i.test(t)) return true; // masked card / account (XX1234, ****1234)
  // Mixed alphanumeric reference IDs (N123456789, AXOMB12345678, ICIC7021): at least 4 digits and few letters.
  const digits = (t.match(/\d/g) || []).length;
  return /^[A-Z0-9]+$/i.test(t) && digits >= 4 && digits >= t.length / 2;
};
const isNoiseToken = (token: string) => {
  const u = upper(token);
  if (!u || CHANNEL_TOKENS.has(u) || BANK_CODES.has(u) || isReference(u) || /^[^\p{L}\p{N}]+$/u.test(u)) return true;
  // A segment made only of channel words ("ECOM PUR", "UPI PAYMENT").
  return u.split(' ').every(word => CHANNEL_TOKENS.has(word) || BANK_CODES.has(word) || isReference(word) || /^[^\p{L}\p{N}]+$/u.test(word));
};

function nameFromVpa(vpa: string) {
  const local = vpa.split('@')[0] || '';
  const words = local.split(/[._-]+/).filter(word => word && !VPA_NOISE.has(word.toLowerCase()) && !/\d{3,}/.test(word) && /\p{L}/u.test(word));
  return words.join(' ');
}

function stripLeadingChannels(text: string) {
  let previous;
  do {
    previous = text;
    text = text.replace(/^(?:UPI|IMPS|NEFT|RTGS|POS|ACH|NACH|ECS|ECOM|MMT|INB|BIL|ONL|PCD|VPS|IPS|P2A|P2M)\b[\s:/.\-]*/i, '');
    text = text.replace(/^(?:[X*]*\d{3,}|[X*]+\d{2,})\b[\s:/.\-]*/i, ''); // card digits / reference after the channel
  } while (text !== previous);
  return text;
}

function stripTrailingNoise(text: string) {
  // Bank/card narrations are upper case. In mixed-case text (typed by a person) only company suffixes are removed.
  const narration = !/\p{Ll}/u.test(text);
  let previous;
  do {
    previous = text;
    const words = text.split(' ');
    if (narration && words.length > 1) {
      const last = upper(words[words.length - 1]);
      const lastTwo = words.length > 2 ? upper(words.slice(-2).join(' ')) : '';
      if (lastTwo && LOCATIONS.has(lastTwo)) text = words.slice(0, -2).join(' ');
      else if (LOCATIONS.has(last) || isReference(last)) text = words.slice(0, -1).join(' ');
    }
    const withoutSuffix = text.replace(COMPANY_SUFFIXES, '').trim();
    if (withoutSuffix) text = withoutSuffix;
  } while (text !== previous);
  return text;
}

function displayCase(text: string) {
  // Leave mixed-case names as the bank or user wrote them ("McDonald's", "CI Review chromium").
  if (/\p{Ll}/u.test(text) && /\p{Lu}/u.test(text)) return text;
  return text.split(' ').map(word => {
    const u = word.toUpperCase();
    if (KEEP_UPPER.has(u.replace(/[^A-Z]/g, ''))) return u;
    return word.toLowerCase().replace(/(^|[-'&.(])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
  }).join(' ');
}

export function merchantKey(name: string) {
  return name.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
}

export function normalizeMerchant(raw: string | null | undefined): NormalizedMerchant {
  const original = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return { name: '', key: '' };

  let candidate = '';
  let vpaName = '';
  const vpa = original.match(/[A-Za-z0-9._-]+@[A-Za-z][A-Za-z0-9.]*/);
  if (vpa) vpaName = nameFromVpa(vpa[0]);

  // Segmented narrations: UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl, NEFT/N123/ACME CORP/HDFC,
  // UPI-ZOMATO LTD-ZOMATO.PAYU@HDFCBANK-HDFC0000499-412345678901-PAYMENT.
  const leadingChannel = /^(?:UPI|IMPS|NEFT|RTGS|POS|ACH|NACH|ECS|ECOM|MMT|INB|BIL|ONL|MB|IB|TPT|VPS|IPS|PCD)\s*[\/\-:]/i.test(original);
  const slashes = (original.match(/\//g) || []).length;
  const separator = (leadingChannel && slashes) || slashes >= 2 ? '/' : leadingChannel && original.includes('-') ? '-' : '';
  if (separator) {
    const segments = original.split(separator).map(segment => segment.trim());
    candidate = segments.find(segment => !segment.includes('@') && !isNoiseToken(segment)) || '';
  } else {
    candidate = original.replace(/[A-Za-z0-9._-]+@[A-Za-z][A-Za-z0-9.]*/g, ' ').replace(/\s+/g, ' ').trim();
  }

  candidate = stripLeadingChannels(candidate.trim());
  candidate = candidate.replace(/[\s,;:|*#]+$/g, '').replace(/^[\s,;:|*#\-]+/g, '').replace(/\s+/g, ' ').trim();
  candidate = stripTrailingNoise(candidate);
  if (!/\p{L}/u.test(candidate)) candidate = vpaName || '';
  if (!candidate) {
    // Nothing recognisable (e.g. a phone-number VPA): keep the raw text so the key is still stable.
    candidate = vpa ? vpa[0].toLowerCase() : original;
    return { name: candidate.slice(0, 60), key: merchantKey(candidate).slice(0, 60) };
  }

  const name = displayCase(candidate).slice(0, 60).trim();
  return { name, key: merchantKey(name).slice(0, 60) };
}
