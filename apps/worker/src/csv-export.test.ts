import { describe, expect, it } from 'vitest';
import { csvCell } from './app-main';

describe('CSV export cells', () => {
  it('neutralizes spreadsheet formulas from merchant or description text', () => {
    for (const value of ['=HYPERLINK("https://evil.example","x")', '+SUM(A1)', '-2+3', '@cmd', '\tcalc', '\rcalc']) {
      expect(csvCell(value).startsWith(`"'`)).toBe(true);
    }
    expect(csvCell('=1+1')).toBe(`"'=1+1"`);
  });
  it('keeps ordinary values, numbers and quoting unchanged', () => {
    expect(csvCell('Swiggy')).toBe('"Swiggy"');
    expect(csvCell(123.45)).toBe('"123.45"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell('Say "hi", then go')).toBe('"Say ""hi"", then go"');
  });
});
