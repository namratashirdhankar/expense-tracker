import { describe, expect, it } from 'vitest';
import { inferMerchant, isBankTransactionContent } from './main';
import { normalizeMerchant } from './merchant';

// Real-world shaped Indian bank emails. Offers and statements come from the same bank addresses as real alerts.
const alerts = {
  hdfcUpi: { subject: '❗ You have done a UPI txn. Check details!', body: 'Dear Customer, Rs.420.00 has been debited from account **1234 to VPA swiggy.stores@axb SWIGGY LIMITED on 16-12-26. Your UPI transaction reference number is 512345678901. If you did not authorize this transaction, please report it immediately.', type: 'EXPENSE' },
  hdfcCard: { subject: 'Alert : Update on your HDFC Bank Credit Card', body: 'Dear Card Member, Thank you for using your HDFC Bank Credit Card ending 1234 for Rs 1099.00 at AMAZON PAY INDIA on 15-12-2026 10:22:11. Authorization code:- 123456. Looking for an offer? Visit our website.', type: 'EXPENSE' },
  axisUpi: { subject: 'Debit transaction alert for Axis Bank A/c', body: 'INR 500.00 debited A/c no. XX1234 16-12-26, 10:15:01 UPI/P2M/512345678901/ZOMATO LTD Not you? SMS BLOCK 1234 to 919951860002', type: 'EXPENSE' },
  axisMerchant: { subject: 'Transaction alert on Axis Bank Credit Card', body: 'Transaction Amount: INR 899 Merchant Name: NETFLIX COM Axis Bank Credit Card No. XX1234 Date & Time: 15-12-2026', type: 'EXPENSE' },
  income: { subject: 'Credit alert', body: 'Your a/c XX1234 is credited by Rs.15000.00 on 15-12-2026 by a/c linked to VPA ravi.kumar@okaxis (UPI Ref no 512345678901)', type: 'INCOME' },
  atm: { subject: 'Cash withdrawal alert', body: 'Rs.2000.00 has been withdrawn from A/c XX1234 at ATM ID S1AW1234 on 15-12-26.', type: 'EXPENSE' },
  bareSubject: { subject: 'Rs. 1099 debited from your HDFC Bank Prepaid Card', body: 'Rs. 1099 has been debited from your HDFC Bank Prepaid Card XX1234 on 15-12-2026.', type: 'EXPENSE' },
};
const promos = {
  smartEmi: { subject: 'Convert your purchase to SmartEMI today', body: 'Dear Customer, your recent purchase of Rs. 51,490 at CROMA is eligible for SmartEMI. Convert now and pay in easy EMIs. T&C apply.' },
  smartEmiBodyOnly: { subject: 'SmartEMI today', body: 'Pay Rs. 51,490 in easy instalments. Convert your card spend to EMI. Click here.' },
  statement: { subject: 'Your HDFC Bank Prepaid Card statement', body: 'Total amount due Rs. 23,090.28. Minimum amount due Rs. 1,155. Payment due date 05-01-2027. Account XX1234.' },
  loan: { subject: 'Pre-approved personal loan of Rs 5,00,000', body: 'Get Rs 5,00,000 credited to your account in 10 seconds. Apply now.' },
  points: { subject: 'Earn more on dining', body: 'Earn 5X reward points on every ₹100 spent on dining with your HDFC Bank Credit Card.' },
  smartEmiActive: { subject: 'Card xx6683 Update: SmartEMI is now active', body: 'Dear Customer, Rs.10,544 has been converted into SmartEMI on your HDFC Bank Credit Card xx6683. A processing fee of Rs 199 has been charged. EMI amount Rs 1,012 for 12 months.' },
  emiBooked: { subject: 'Transaction alert', body: 'Your EMI booking of Rs 25,000 on card ending 1234 is successful. Converted into EMI for 6 months.' },
  otp: { subject: 'OTP for transaction', body: 'OTP for transaction of Rs 999.00 at AMAZON on your card ending 1234 is 123456. Do not share.' },
};

describe('bank email classification', () => {
  it.each(Object.entries(alerts))('imports the real alert: %s', (_name, mail) => {
    expect(isBankTransactionContent(`${mail.subject}\n${mail.body}`, mail.subject)).toBe(true);
  });
  it.each(Object.entries(promos))('skips the offer, statement or OTP: %s', (_name, mail) => {
    expect(isBankTransactionContent(`${mail.subject}\n${mail.body}`, mail.subject)).toBe(false);
  });
});

describe('merchant names', () => {
  const name = (mail: { subject: string; body: string; type: string }) => {
    const raw = inferMerchant(`${mail.subject}\n${mail.body}`, mail.subject, mail.type);
    return normalizeMerchant(raw).name || raw;
  };
  it('uses the payee the bank names', () => {
    expect(name(alerts.hdfcUpi)).toMatch(/swiggy/i);
    expect(name(alerts.hdfcCard)).toMatch(/amazon/i);
    expect(name(alerts.axisUpi)).toMatch(/zomato/i);
    expect(name(alerts.axisMerchant)).toMatch(/netflix/i);
    expect(name(alerts.income)).toMatch(/ravi/i);
  });
  it('never uses an amount, the bank or the card as the name', () => {
    for (const mail of Object.values(alerts)) {
      const merchant = name(mail);
      expect(merchant).not.toMatch(/^(rs|inr|₹)|\d{3,}|hdfc bank|prepaid card|credit card|a\/c|account/i);
    }
  });
  it('rejects bank and card names seen in live imports', () => {
    const odd = [
      { subject: 'Debit alert', body: 'Rs.500.00 has been debited from your account with Bank of Maharashtra on 12-12-26 towards HDFC BANK PREPAID CARD.', type: 'EXPENSE' },
      { subject: 'Rs. 1999 debited', body: 'Rs. 1999 has been debited from your HDFC Bank account XX1234 by HDFC Bank on 12-12-26.', type: 'EXPENSE' },
    ];
    for (const mail of odd) expect(name(mail)).not.toMatch(/bank|prepaid|^rs/i);
  });
  it('falls back to a plain label for the kind of transaction', () => {
    expect(name(alerts.atm)).toBe('ATM withdrawal');
    expect(name(alerts.bareSubject)).toBe('Card payment');
  });
});
