import { describe, expect, it } from 'vitest';
import { planValidationBatches, runWithConcurrencyLimit } from './validate-html.js';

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
