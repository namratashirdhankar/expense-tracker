import { describe, expect, it } from 'vitest';
import { MERCHANT_LABELS, inferMerchant, isBankTransactionContent } from './main';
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
    for (const mail of odd) expect(name(mail)).not.toMatch(/hdfc|maharashtra|^rs/i);
  });
  it('falls back to a plain label for the kind of transaction', () => {
    expect(name(alerts.atm)).toBe('ATM withdrawal');
    expect(name(alerts.bareSubject)).toBe('Card payment');
  });
});

describe('real alert formats (anonymised)', () => {
  const cases: [string, string][] = [
    ["Credit card bill payment", "Rs.15000.00 debited via Debit Card **0000 HDFC BANK --> Dear Customer, Greetings from HDFC Bank! Rs.1234.00 is debited from your HDFC Bank Debit Card ending 1234 at PZ HDFC CC BILLPAY on 17 Dec, 1234 at 10:58:39. For more details on this transaction, please log in to NetBanking -> Accounts. If you did not authorize this transaction, please report it immediately at: 1. When in India (Toll free): 1234 258 1234 2. When abroad: +1234 1234 3. Or SMS \"BLOCK DEBIT CARD 1234\" to 1234 We're here to support you in every step of the way. Warm regards, HDFC Bank This is a system-generated email. Please do"],
    ["Prepaid card top-up", "Rs.23090.28 debited via Debit Card **0000 HDFC BANK --> Dear Customer, Greetings from HDFC Bank! Rs.1234.28 is debited from your HDFC Bank Debit Card ending 1234 at HDFC BANK PREPAID CARD on 15 Dec, 1234 at 19:25:37. For more details on this transaction, please log in to NetBanking -> Accounts. If you did not authorize this transaction, please report it immediately at: 1. When in India (Toll free): 1234 258 1234 2. When abroad: +1234 1234 3. Or SMS \"BLOCK DEBIT CARD 1234\" to 1234 We're here to support you in every step of the way. Warm regards, HDFC Bank This is a system-generated email. Pleas"],
    ["openai", "A payment was made using your Credit Card HDFC BANK --> Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 1234.00 has been debited from your HDFC Bank Credit Card ending 1234 towards OPENAI *CHATGPT SUBSCR on 15 Dec, 1234 at 16:01:32 . To check your available balance, outstanding amount, or view recent transactions, you may use: Mycards: https://example WhatsApp Banking: https://example Important Note: If you did not authorise this transaction, please act immediately. Your safety is our top priority, and we are here to help. What You Can Do: Report Unauthorised Tran"],
    ["blinkit", "❗  You have done a UPI txn. Check details! HDFC BANK --> Dear Customer , Greetings from HDFC Bank! We're sharing this alert to help you quickly check a recent UPI transaction made using your RuPay Credit Card. Transaction Details: Rs.726.00 has been debited from your RuPay Credit Card (ending 1234) Paid to blinkit.payu@hdfcbank Date: 11-10-26 UPI Transaction Reference Number: 1234 Important Note: If you made this transaction, no action is needed. If you did not make this transaction, please act immediately. Your safety and trust are very important to us, and we are here to support you at every"],
    ["ravi kumar", "❗  You have done a UPI txn. Check details! HDFC BANK --> Dear Customer, Greetings from HDFC Bank! Rs.450.00 is debited from your account ending 1234 towards VPA 1234@axl (RAVI KUMAR) on 10-10-26. UPI transaction reference no.: 1234. If you did not authorize this transaction, please report it immediately at: a. When in India (Toll free): 1234 258 1234 b. When abroad: 1234 1234 c. Or SMS 'BLOCK UPI' to 1234. We're here to support you in every step of the way. Warm regards, HDFC Bank For more details on Service charges and Fees, click here. © HDFC Bank"],
    ["mf utilities", "Account update for your HDFC Bank A / c Dear Customer, Rs.1234.00 has been debited from HDFC Bank Account Number XXXXXXXXXX0000 towards MF Utilities India Pvt Ltd/000000000000000CE00F with UMRN HDFC0000000000000000 on 05-Oct-1234. Assuring you of our best services at all times. If you have not done above transaction, please immediately call on 1234 to report such transaction. Warm Regards, HDFC Bank. If you wish to modify alert type or unsubscribe from Insta Alerts, login to NetBanking>Insta Alerts or visit your Branch."],
    ["swiggy", "A payment was made using your Credit Card HDFC BANK --> Dear Customer, Greetings from HDFC Bank. We would like to inform you that Rs. 1234.00 has been debited from your HDFC Bank Credit Card ending 1234 towards SWIGGY PVT LTD FOOD1 on 18 Oct, 1234 at 23:01:56 . To check your available balance, outstanding amount, or view recent transactions, you may use: Mycards: https://example WhatsApp Banking: https://example Important Note: If you did not authorise this transaction, please act immediately. Your safety is our top priority, and we are here to help. What You Can Do: Report Unauthorised Transa"],
    ["asha patil", "UPI/IMPS/MB Transaction Alert Dear Customer,\r \r Thanking you for banking with Canara Bank.\r \r An amount of INR 15,000.00 has been CREDITED on 30/11/26 to your account XXXXX00003 from ASHA PATIL with UPI Ref No.:1234. Total Available Balance INR 19,036.62.If you are not expecting this credit or suspect any fraudulent activity, please contact: 1234\r \r \r This is an auto generated mail"],
    ["priya sharma", "View: Account update for your HDFC Bank A/c HDFC BANK --> Dear Customer, Greetings from HDFC Bank! We're writing to inform you that Rs.1234.00 has been successfully credited to your HDFC Bank account ending in 1234. Transaction Details: a. Date: 10-10-26 b. Sender: PRIYA SHARMA (VPA: priya.s@okicici) c. UPI Reference No.: 1234 Need Help? India (Toll-Free): 1234 258 1234 International: 91 22 1234 1234 Or, you can visit your nearest HDFC Bank branch. Thank you for banking with HDFC Bank. Warm Regards, HDFC Bank For more details on Service charges and Fees, click here. © HDFC Bank"],
    ["ATM withdrawal", "View: Account update for your HDFC Bank A/c HDFC BANK --> Dear Card Holder, Thank you for using your HDFC Bank Debit Card ending 1234 for ATM withdrawal for Rs 1234.00 in CITY at MAIN ROAD BR on 27-10-1234 09:17:24. After the above transaction, the total available balance on your card is Rs 1234.05. For more details on this transaction please visit Netbanking-Login here - Accounts. Not you? Please sms BLOCK DEBIT CARD 1234 to 1234 to block the card immediately or call on 1234 to report this transaction. Regards HDFC Bank (This is a system generated mail and should not be replied to) For mor"],
    ["swiggy", "A refund was processed to your Credit Card from the merchant HDFC BANK --> Dear Customer, Greetings from HDFC Bank! A transaction reversal of Rs. 108.00 has been initiated to your HDFC Bank Credit Card ending 1234 From Merchant: SWIGGY PVT LTD FOOD1 Date Time: 18 Oct, 1234 at 23:52:36 Please allow up to 48 hours for the reversal to reflect in your card statement. Important Note: If you did not authorise this transaction, please act immediately. Your safety is our top priority, and we are here to help. What You Can Do: Report Unauthorised Transaction Call HDFC Bank Helpline at 1234 258 1234 Sub"],
    ["rohan mehta", "❗  You have done a UPI txn. Check details! HDFC BANK --> Dear Customer, Greetings from HDFC Bank! Rs.49.00 is debited from your account ending 1234 towards VPA rohan.m@okhdfcbank (ROHAN MEHTA) on 12-10-26. UPI transaction reference no.: 1234. If you did not authorize this transaction, please report it immediately at: a. When in India (Toll free): 1234 258 1234 b. When abroad: 1234 1234 c. Or SMS 'BLOCK UPI' to 1234. We're here to support you in every step of the way. Warm regards, HDFC Bank For more details on Service charges and Fees, click here. © HDFC Bank"],
    ["reliance", "INR 2031.88 spent on credit card no. XX0000 06-10-1234 Dear Customer, \r  \r  \r  Here's the summary of your Axis Bank Credit Card Transaction: \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  Transaction Amount: \r  \r  \r  INR 1234.88\r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  Merchant Name: \r  \r  \r  RELIANCE RE \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  Axis Bank Credit Card No. \r  \r  \r  XX0000\r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  Date & Time: \r  \r  \r  06-10-1234, 11:32:28 IST \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  \r  Available Limit*"],
  ];
  it.each(cases)('names the payee: %s', (expected, text) => {
    const type = /credited|received|reversal/i.test(text) ? 'INCOME' : 'EXPENSE';
    const raw = inferMerchant(text, '', type);
    const shown = (normalizeMerchant(raw).name || raw).toLowerCase();
    expect(shown).toContain(expected.toLowerCase());
  });
});

describe('UPI IDs and PayZapp names', () => {
  const upi = (vpa: string) => inferMerchant(`Rs.500.00 has been debited from your RuPay Credit Card (ending 1234) Paid to ${vpa} Date: 10-10-26 UPI Transaction Reference Number: 1234`, '', 'EXPENSE');
  it('shows readable UPI IDs and labels masked or numeric ones', () => {
    expect(normalizeMerchant(upi('blinkit.payu@hdfcbank')).name).toMatch(/blinkit/i);
    expect(upi('***********mart@axb')).toBe('UPI payment');
    expect(upi('q557461764@ybl')).toBe('UPI payment');
    expect(upi('*********************2902@yesbank')).toBe('UPI payment');
  });
  it('drops the PayZapp prefix', () => {
    expect(inferMerchant('Rs.1200.00 is debited from your HDFC Bank Debit Card ending 1234 at PZELECTRICITY on 17 Dec, 2026 at 10:58:39.', '', 'EXPENSE')).toBe('ELECTRICITY');
    expect(inferMerchant('Rs.299.00 is debited from your HDFC Bank Debit Card ending 1234 at PZRECHARGE NON BBPS on 17 Dec, 2026 at 10:58:39.', '', 'EXPENSE')).toBe('RECHARGE NON BBPS');
  });
});

describe('alert wording is never a name', () => {
  it('labels HDFC RuPay alerts with a hidden UPI ID and ignores sentence fragments', () => {
    const subject = '❗  You have done a UPI txn. Check details!';
    const body = "HDFC BANK --> Dear Customer , Greetings from HDFC Bank! We're sharing this alert to help you quickly check a recent UPI transaction made using your RuPay Credit Card. Transaction Details: Rs.500.00 has been debited from your RuPay Credit Card (ending 1234) Paid to q90023747@ybl Date: 10-10-26 UPI Transaction Reference Number: 1234";
    expect(inferMerchant(`${subject}\n${body}`, subject, 'EXPENSE')).toBe('UPI payment');
    expect(inferMerchant('Rs.10 has been debited. Click here to manage your e-Mandates. Please call to report if this transaction was not authorized.', '', 'EXPENSE')).not.toMatch(/manage|report|your/i);
  });
  it('does not use the subject as the payee', () => {
    const subject = 'UPI/IMPS/MB Transaction Alert';
    expect(inferMerchant(`${subject}\nAn amount of INR 500.00 has been DEBITED on 30/11/26 from your account XX1234.`, subject, 'EXPENSE')).not.toMatch(/imps|mb/i);
  });
});

describe('whole words only', () => {
  it('reads "towards THE …" and never splits words like total or towards', () => {
    expect(inferMerchant('Rs. 1450.00 has been debited from your HDFC Bank Credit Card ending 1234 towards THE DRIZZLE RESTO BAR on 12 Oct, 2026 at 21:01:56 .', '', 'EXPENSE')).toBe('THE DRIZZLE RESTO BAR');
    expect(inferMerchant('An amount of INR 500.00 has been DEBITED on 30/11/26. Total Available Balance INR 1,000. Dear Customer, call to Block/Reissue your card.', '', 'EXPENSE')).not.toMatch(/tal|dear|block/i);
  });
});

describe('labels', () => {
  it('keeps UPI payment as written', () => {
    expect(MERCHANT_LABELS.has('UPI payment')).toBe(true);
    expect(normalizeMerchant('UPI payment').name).not.toBe('UPI payment'); // why labels skip normalizeMerchant
  });
});

describe('shop QR codes and fraud help-lines', () => {
  it('labels QR-code UPI IDs and skips report-fraud text', () => {
    expect(inferMerchant('Rs.120.00 has been debited from account 1234 to VPA paytmqr6uv84j@paytm on 01-12-26.', '', 'EXPENSE')).toBe('UPI payment');
    expect(inferMerchant('Rs.120.00 debited from account 1234 on 01-12-26. Not you? Report to reportfraud@bank.example', '', 'EXPENSE')).not.toMatch(/fraud/i);
  });
});
