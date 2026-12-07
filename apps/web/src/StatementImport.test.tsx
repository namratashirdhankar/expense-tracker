import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import StatementImport from './StatementImport';

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);
const headers = ['When', 'Narration', 'Withdrawal Amt.', 'Deposit Amt.'];
const rows = [
  { line: 2, date: '2026-11-02', description: 'UPI-SWIGGY-swiggy@ybl', merchant: 'Swiggy', amount: 1240, type: 'EXPENSE', balance: null, status: 'duplicate',
    duplicateOf: { id: 'gm', description: 'Swiggy order', merchant: 'Swiggy', occurredAt: '2026-11-03T08:00:00Z', amount: 1240, source: 'Gmail' } },
  { line: 3, date: '2026-11-03', description: 'NEFT SALARY', merchant: 'Salary', amount: 50000, type: 'INCOME', balance: null, status: 'ready' },
  { line: 4, date: '2026-11-04', description: 'POS AMAZON', merchant: 'Amazon', amount: 999.5, type: 'EXPENSE', balance: null, status: 'ready' },
  { line: 5, date: null, description: 'Bad', merchant: 'Bad', amount: 10, type: 'EXPENSE', balance: null, status: 'error', error: 'We couldn\'t read the date "99/99/26". Try another date format.' },
];
const preview = (mapping: any) => ({
  fileName: 'nov.csv', headers, mapping, detected: { mapping: { description: 1, debit: 2, credit: 3 }, dateFormat: 'dmy' }, dateFormat: 'dmy', amountSign: 'negative-is-expense',
  missing: mapping.date == null ? ['date'] : [], messages: mapping.date == null ? ["We couldn't find a date column — pick it below."] : [],
  sample: [['02/11/26', 'UPI-SWIGGY-swiggy@ybl', '1,240.00', '']], rows: mapping.date == null ? [] : rows,
  summary: mapping.date == null ? { total: 0, ready: 0, duplicates: 0, errors: 0, skipped: 0 } : { total: 4, ready: 2, duplicates: 1, errors: 1, skipped: 1 },
});
let commitBody: any = null;

beforeEach(() => {
  commitBody = null;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const body = JSON.parse(String(init?.body || '{}'));
    if (url.endsWith('/import/statement/preview')) return jsonResponse(preview(body.mapping || { description: 1, debit: 2, credit: 3 }));
    if (url.endsWith('/import/statement/commit')) { commitBody = body; return jsonResponse({ imported: 2, skippedDuplicates: 0, skippedErrors: 1, excluded: 1 }, 201); }
    return jsonResponse({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const csvFile = (name = 'nov.csv', content = 'When,Narration\n02/11/26,x', type = 'text/csv') => new File([content], name, { type });
const upload = (file: File) => fireEvent.change(screen.getByLabelText('Statement CSV file'), { target: { files: [file] } });

describe('StatementImport', () => {
  it('walks through upload, column mapping, preview and import', async () => {
    const onImported = vi.fn(); const onOpenReview = vi.fn();
    render(<StatementImport accounts={[{ id: 'acc', name: 'HDFC Savings' }]} onBack={() => {}} onImported={onImported} onOpenReview={onOpenReview} />);
    expect(screen.getByRole('list', { name: 'Import steps' })).toBeInTheDocument();
    upload(csvFile());

    // Step 2: the date column was not detected -> friendly message and a mapping control.
    expect(await screen.findByText(/couldn't find a date column — pick it below/)).toBeInTheDocument();
    expect(screen.getByText('Map columns').closest('li')).toHaveAttribute('aria-current', 'step');
    fireEvent.click(screen.getByRole('button', { name: 'Preview rows →' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pick the column with the transaction date.');
    fireEvent.change(screen.getByLabelText('Date column'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('Import into account'), { target: { value: 'acc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview rows →' }));

    // Step 3: preview with duplicates and errors.
    const list = await screen.findByRole('list', { name: 'Rows to import' });
    expect(screen.getByText(/possible duplicate/)).toBeInTheDocument();
    expect(within(list).getByText(/Looks like “Swiggy” on/)).toBeInTheDocument();
    expect(within(list).getByText(/couldn't read the date/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Import 2 to Review →' })).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Include anyway: row 2/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Import: row 4/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 to Review →' }));

    expect(await screen.findByText('2 transactions added to Review')).toBeInTheDocument();
    expect(commitBody).toMatchObject({ fileName: 'nov.csv', accountId: 'acc', includeDuplicateLines: [2], excludeLines: [4], mapping: { date: 0, description: 1, debit: 2, credit: 3 } });
    expect(onImported).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Review Inbox →' }));
    expect(onOpenReview).toHaveBeenCalled();
  });

  it('rejects files that are not CSV or are too large, before uploading', async () => {
    render(<StatementImport accounts={[]} onBack={() => {}} onImported={() => {}} onOpenReview={() => {}} />);
    upload(csvFile('statement.pdf', 'x', 'application/pdf'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/choose a .csv file/i);
    upload(csvFile('big.csv', 'x'.repeat(1_000_001)));
    expect(await screen.findByRole('alert')).toHaveTextContent(/over 1 MB/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('shows the server error when the file cannot be read', async () => {
    (fetch as any).mockImplementationOnce(() => jsonResponse({ error: 'This file is empty. Export the statement again as CSV and upload it.' }, 400));
    render(<StatementImport accounts={[]} onBack={() => {}} onImported={() => {}} onOpenReview={() => {}} />);
    // The input is cleared so choosing the same file again (after fixing it) fires a new change.
    let cleared = false;
    Object.defineProperty(screen.getByLabelText('Statement CSV file'), 'value', { configurable: true, get: () => '', set: (value: string) => { if (value === '') cleared = true; } });
    upload(csvFile());
    expect(await screen.findByRole('alert')).toHaveTextContent('This file is empty');
    await waitFor(() => expect(screen.getByText('Choose a CSV file')).toBeInTheDocument());
    expect(cleared).toBe(true);
  });
});
