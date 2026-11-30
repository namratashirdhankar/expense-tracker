import { describe, expect, it } from 'vitest';
import { merchantKey, normalizeMerchant } from './merchant';

// Realistic narrations from Indian bank statements, SMS/email alerts and card slips.
const cases: [raw: string, name: string, key: string][] = [
  // UPI (slash-separated, as in HDFC/ICICI/Axis/Kotak alerts and statements)
  ['UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl/Payment', 'Zomato', 'zomato'],
  ['UPI/DR/412345678901/ZOMATO/YESB/...', 'Zomato', 'zomato'],
  ['UPI/CR/412398765432/RAHUL SHARMA/SBIN/rahul.sharma@okaxis/Lunch', 'Rahul Sharma', 'rahulsharma'],
  ['UPI/P2M/412311112222/Swiggy/UTIB/swiggy@axisbank', 'Swiggy', 'swiggy'],
  ['UPI/412345678901/DR/BIGBASKET/ICIC/bigbasket.rzp@icici', 'Bigbasket', 'bigbasket'],
  ['UPIOUT/412345678901/blinkit@hdfcbank/BLINKIT/HDFC', 'Blinkit', 'blinkit'],
  // UPI (hyphen-separated HDFC statement format)
  ['UPI-ZOMATO LTD-ZOMATO.PAYU@HDFCBANK-HDFC0000499-412345678901-PAYMENT FROM PHONE', 'Zomato', 'zomato'],
  ['UPI-SWIGGY-SWIGGY@ICICI-ICIC0DC0099-412345678901-UPI', 'Swiggy', 'swiggy'],
  // Card / POS
  ['POS 4242 SWIGGY BANGALORE', 'Swiggy', 'swiggy'],
  ['POS XX4242 AMAZON PAY INDIA PVT LTD MUMBAI IN', 'Amazon Pay', 'amazonpay'],
  ['POS/UBER INDIA SYSTEMS/GURGAON', 'Uber India Systems', 'uberindiasystems'],
  ['PCD/4321/IRCTC WEB/NEW DELHI', 'IRCTC Web', 'irctcweb'],
  ['ECOM PUR/MYNTRA DESIGNS/BENGALURU', 'Myntra Designs', 'myntradesigns'],
  ['MAKEMYTRIP INDIA PVT LTD NEW DELHI', 'Makemytrip', 'makemytrip'],
  // NEFT / IMPS / ACH
  ['NEFT/N123241234567890/ACME TECHNOLOGIES PVT LTD/HDFC', 'Acme Technologies', 'acmetechnologies'],
  ['IMPS/P2A/412345678901/PRIYA NAIR/KKBK/Rent', 'Priya Nair', 'priyanair'],
  ['ACH/D/ZERODHA BROKING LTD/ICICI7021234567', 'Zerodha Broking', 'zerodhabroking'],
  ['NEFT-HDFCN52024123456789-ACME CORP-SALARY OCT', 'Acme Corp', 'acmecorp'],
  // VPAs only
  ['swiggy@icici', 'Swiggy', 'swiggy'],
  ['zomato.payu@hdfcbank', 'Zomato', 'zomato'],
  ['paytmqr281005050101abc@paytm', 'paytmqr281005050101abc@paytm', 'paytmqr281005050101abcpaytm'],
  ['9876543210@ybl', '9876543210@ybl', '9876543210ybl'],
  // Already-clean or human-typed names are kept as written
  ['Swiggy', 'Swiggy', 'swiggy'],
  ['SWIGGY', 'Swiggy', 'swiggy'],
  ['TOIT', 'Toit', 'toit'],
  ["McDonald's", "McDonald's", 'mcdonalds'],
  ['Dinner at Toit', 'Dinner at Toit', 'dinnerattoit'],
  ['CI Review chromium', 'CI Review chromium', 'cireviewchromium'],
  ['Coffee in Pune', 'Coffee in Pune', 'coffeeinpune'],
  ['Dr Lal PathLabs', 'Dr Lal PathLabs', 'drlalpathlabs'],
  ['Transfer to A/C XX1234', 'Transfer to A/C XX1234', 'transfertoacxx1234'],
];

describe('normalizeMerchant', () => {
  it.each(cases)('%s → %s', (raw, name, key) => {
    expect(normalizeMerchant(raw)).toEqual({ name, key });
  });

  it('returns empty name and key for empty input', () => {
    expect(normalizeMerchant('')).toEqual({ name: '', key: '' });
    expect(normalizeMerchant(null)).toEqual({ name: '', key: '' });
    expect(normalizeMerchant('   ')).toEqual({ name: '', key: '' });
  });

  it('gives the same key to the same merchant across payment rails', () => {
    const keys = ['UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl', 'POS 4242 ZOMATO BANGALORE', 'zomato.payu@hdfcbank', 'Zomato', 'ZOMATO LTD']
      .map(raw => normalizeMerchant(raw).key);
    expect(new Set(keys)).toEqual(new Set(['zomato']));
  });

  it('is idempotent on its own output', () => {
    for (const [raw] of cases) {
      const once = normalizeMerchant(raw);
      expect(normalizeMerchant(once.name).key).toBe(once.key);
    }
  });

  it('caps very long narrations', () => {
    expect(normalizeMerchant('A'.repeat(200)).name.length).toBeLessThanOrEqual(60);
  });

  it('builds keys from letters and digits only', () => {
    expect(merchantKey('Amazon Pay')).toBe(merchantKey('AMAZONPAY'));
    expect(merchantKey('Café Coffee Day')).toBe('cafecoffeeday');
  });
});
