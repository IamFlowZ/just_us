/** M2-18 U5, tester round: the merged module keeps the sync and the async behaviour of the two it replaced. */
import { describe, expect, it } from 'vitest';
import {
  rethrowWithErrorCode,
  withErrorCode,
  withErrorCodeAsync,
} from './error-code-in-message.js';
import { WebDatabaseUnavailableError } from './errors.js';

const original = new WebDatabaseUnavailableError('localhost:5433/justus', new Error('refused'));

async function caught(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('error-code-in-message (tester)', () => {
  it('async: code first in message (what Astro prints from getStaticPaths), name kept, cause is the original', async () => {
    const thrown = (await caught(() =>
      withErrorCodeAsync(async () => {
        throw original;
      }),
    )) as Error;
    expect(thrown.message.startsWith('WEB_DATABASE_UNAVAILABLE: ')).toBe(true);
    expect(thrown.message.match(/WEB_DATABASE_UNAVAILABLE/g)).toHaveLength(1);
    expect(thrown.name).toBe('WebDatabaseUnavailableError');
    expect(thrown.cause).toBe(original);
  });

  it('sync and async produce the same error shape for the same input', async () => {
    let sync: Error | undefined;
    try {
      withErrorCode(() => {
        throw original;
      });
    } catch (error) {
      sync = error as Error;
    }
    const asyncError = (await caught(() =>
      withErrorCodeAsync(() => Promise.reject(original)),
    )) as Error;
    expect({ name: sync?.name, message: sync?.message }).toEqual({
      name: asyncError.name,
      message: asyncError.message,
    });
  });

  it('non-project errors and non-Error throwables pass through by identity', async () => {
    const plain = new TypeError('x');
    expect(() =>
      withErrorCode(() => {
        throw plain;
      }),
    ).toThrow(plain);
    for (const thrown of ['text', 7, null, undefined]) {
      expect(await caught(() => withErrorCodeAsync(() => Promise.reject(thrown)))).toBe(thrown);
    }
    expect(() => rethrowWithErrorCode(plain)).toThrow(plain);
  });

  it('wrapping twice does not stack the code (already-wrapped errors are not project errors)', () => {
    let once: unknown;
    try {
      rethrowWithErrorCode(original);
    } catch (error) {
      once = error;
    }
    let twice: unknown;
    try {
      rethrowWithErrorCode(once);
    } catch (error) {
      twice = error;
    }
    expect(twice).toBe(once);
  });

  it('sync work returning a promise is not awaited (withErrorCode is for sync work only)', () => {
    const promise = Promise.resolve(1);
    expect(withErrorCode(() => promise)).toBe(promise);
  });
});
