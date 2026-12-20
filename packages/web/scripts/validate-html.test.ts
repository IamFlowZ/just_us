import { describe, expect, it } from 'vitest';
import {
  batchTimeoutMilliseconds,
  capReportLines,
  describeFailedBatch,
  escapeGlobPath,
  planValidationBatches,
  runWithConcurrencyLimit,
} from './validate-html.js';

describe('planValidationBatches', () => {
  it('cuts the page list into consecutive batches, the last one short', () => {
    const pages = ['a.html', 'b.html', 'c.html', 'd.html', 'e.html'];
    expect(planValidationBatches(pages, 2)).toEqual([
      ['a.html', 'b.html'],
      ['c.html', 'd.html'],
      ['e.html'],
    ]);
    expect(planValidationBatches(pages, 5)).toEqual([pages]);
    expect(planValidationBatches([], 2)).toEqual([]);
  });

  it('rejects a batch size that is not a positive integer', () => {
    expect(() => planValidationBatches(['a.html'], 0)).toThrow(RangeError);
    expect(() => planValidationBatches(['a.html'], 1.5)).toThrow(RangeError);
  });
});

describe('runWithConcurrencyLimit', () => {
  it('never runs more than the limit at once and keeps results in task order', async () => {
    let running = 0;
    let peak = 0;
    const tasks = Array.from({ length: 9 }, (_, index) => async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      return index * 10;
    });
    expect(await runWithConcurrencyLimit(tasks, 4)).toEqual([0, 10, 20, 30, 40, 50, 60, 70, 80]);
    expect(peak).toBe(4);
  });

  it('runs nothing for no tasks and propagates a failing task', async () => {
    expect(await runWithConcurrencyLimit([], 4)).toEqual([]);
    await expect(
      runWithConcurrencyLimit([() => Promise.reject(new Error('batch crashed'))], 4),
    ).rejects.toThrow('batch crashed');
  });
});

describe('batchTimeoutMilliseconds', () => {
  it('gives a base allowance plus one per page', () => {
    expect(batchTimeoutMilliseconds(1)).toBe(21_000);
    expect(batchTimeoutMilliseconds(400)).toBe(420_000);
  });
});

describe('describeFailedBatch', () => {
  const pages = ['bills/a/index.html', 'bills/b/index.html', 'votes/z/index.html'];

  it('names the 1-based batch, its first and last page, and why it failed', () => {
    expect(describeFailedBatch(1, 3, pages, { kind: 'failed', exitCode: 1, report: 'x' })).toBe(
      'batch 2 of 3 (bills/a/index.html .. votes/z/index.html, 3 page(s)): html-validate exited 1',
    );
    expect(
      describeFailedBatch(0, 1, pages, { kind: 'killed', signal: 'SIGKILL', report: '' }),
    ).toMatch(/^batch 1 of 1 .*: html-validate was killed by SIGKILL$/);
    expect(
      describeFailedBatch(0, 1, pages, {
        kind: 'timedOut',
        timeoutMilliseconds: 21_000,
        report: '',
      }),
    ).toMatch(/: html-validate timed out after 21 s and was killed$/);
  });
});

describe('escapeGlobPath', () => {
  it('turns each glob metacharacter into a one-character class, and commas beside braces into ?', () => {
    expect(escapeGlobPath('bills/hb[1]/index.html')).toBe('bills/hb[[]1[]]/index.html');
    expect(escapeGlobPath('a{b,c}/q?x/s*t.html')).toBe('a[{]b?c[}]/q[?]x/s[*]t.html');
    expect(escapeGlobPath('bills/a,b/index.html')).toBe('bills/a,b/index.html');
    expect(escapeGlobPath('bills/in-2027-hb-1001/index.html')).toBe(
      'bills/in-2027-hb-1001/index.html',
    );
  });
});

describe('capReportLines', () => {
  it('keeps a short report whole, without its trailing newline', () => {
    expect(capReportLines('a\nb\n', 3)).toBe('a\nb');
  });

  it('keeps the first lines of a long report and counts the rest', () => {
    const report = Array.from({ length: 250 }, (_, index) => `line ${index + 1}`).join('\n');
    const capped = capReportLines(report);
    const lines = capped.split('\n');
    expect(lines).toHaveLength(201);
    expect(lines[199]).toBe('line 200');
    expect(lines[200]).toBe('… and 50 more lines');
  });
});
