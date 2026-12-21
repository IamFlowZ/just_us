import { describe, expect, it } from 'vitest';
import {
  rethrowWithErrorCode,
  withErrorCode,
  withErrorCodeAsync,
} from './error-code-in-message.js';
import { WebStoredDataInvalidError, WebUnofficialSummaryError } from './errors.js';

describe('withErrorCode (page render)', () => {
  it('returns the result of work that succeeds', () => {
    expect(withErrorCode(() => 42)).toBe(42);
  });

  it('keeps the class name and puts the code first in the message, with the original as cause', () => {
    const original = new WebUnofficialSummaryError('/bills/us/119/hr/1', 'llm', 'generated text');
    let thrown: unknown;
    try {
      withErrorCode(() => {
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
      withErrorCode(() => {
        throw other;
      }),
    ).toThrow(other);
  });
});

describe('withErrorCodeAsync (getStaticPaths, routes)', () => {
  it('returns the result of work that succeeds', async () => {
    await expect(withErrorCodeAsync(async () => 42)).resolves.toBe(42);
  });

  it('puts the code first in the message, keeps the class name and the original as cause', async () => {
    const original = new WebStoredDataInvalidError(
      { table: 'legislators', naturalKey: 'andy-zay', column: 'website_url' },
      'not http',
    );
    const thrown = await withErrorCodeAsync(async () => {
      throw original;
    }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(`WEB_STORED_DATA_INVALID: ${original.message}`);
    // M2-18: the async variant now keeps `name` too (Astro does not print it for getStaticPaths).
    expect((thrown as Error).name).toBe('WebStoredDataInvalidError');
    expect((thrown as Error).cause).toBe(original);
  });

  it('lets any other error through unchanged', async () => {
    const original = new RangeError('bad date');
    await expect(
      withErrorCodeAsync(async () => {
        throw original;
      }),
    ).rejects.toBe(original);
  });
});

describe('rethrowWithErrorCode', () => {
  it('re-throws a non-error value unchanged', () => {
    expect(() => rethrowWithErrorCode('a string')).toThrow('a string');
  });
});
