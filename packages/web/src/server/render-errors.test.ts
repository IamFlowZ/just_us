import { describe, expect, it } from 'vitest';
import { WebUnofficialSummaryError } from './errors.js';
import { withErrorCodeInRenderError } from './render-errors.js';

describe('withErrorCodeInRenderError', () => {
  it('returns the result of work that succeeds', () => {
    expect(withErrorCodeInRenderError(() => 42)).toBe(42);
  });

  it('keeps the class name and puts the code first in the message, with the original as cause', () => {
    const original = new WebUnofficialSummaryError('/bills/us/119/hr/1', 'llm', 'generated text');
    let thrown: unknown;
    try {
      withErrorCodeInRenderError(() => {
        throw original;
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(String(thrown)).toBe(
      `WebUnofficialSummaryError: WEB_UNOFFICIAL_SUMMARY: ${original.message}`,
    );
    expect((thrown as Error).cause).toBe(original);
  });

  it('lets any other error through unchanged', () => {
    const other = new RangeError('bad date');
    expect(() =>
      withErrorCodeInRenderError(() => {
        throw other;
      }),
    ).toThrow(other);
  });
});
