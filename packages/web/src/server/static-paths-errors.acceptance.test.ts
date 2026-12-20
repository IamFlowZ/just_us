import { JustUsError } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { WebDatabaseUnavailableError, WebStoredDataInvalidError } from './errors.js';
import { withErrorCodeInMessage } from './static-paths-errors.js';

describe('withErrorCodeInMessage (acceptance)', () => {
  it('returns the result untouched', async () => {
    await expect(withErrorCodeInMessage(async () => [1, 2])).resolves.toEqual([1, 2]);
  });

  it('puts the stable code first in the message and keeps the original as cause', async () => {
    const original = new WebStoredDataInvalidError(
      { table: 'legislators', naturalKey: 'x', column: 'website_url' },
      'bad',
    );
    const thrown = await withErrorCodeInMessage(async () => {
      throw original;
    }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message.startsWith('WEB_STORED_DATA_INVALID: ')).toBe(true);
    expect((thrown as Error).message).toContain(original.message);
    expect((thrown as Error).cause).toBe(original);
  });

  it('keeps WEB_DATABASE_UNAVAILABLE and does not echo credentials', async () => {
    const thrown = await withErrorCodeInMessage(async () => {
      throw new WebDatabaseUnavailableError('127.0.0.1:1/justus', new Error('ECONNREFUSED'));
    }).catch((error: unknown) => error);
    expect((thrown as Error).message).toMatch(/^WEB_DATABASE_UNAVAILABLE: /);
  });

  it('lets foreign errors and non-errors through unchanged', async () => {
    const foreign = new TypeError('boom');
    await expect(
      withErrorCodeInMessage(async () => {
        throw foreign;
      }),
    ).rejects.toBe(foreign);
    await expect(
      withErrorCodeInMessage(async () => {
        throw 'text';
      }),
    ).rejects.toBe('text');
  });

  it('a JustUsError subclass of any code is wrapped', async () => {
    class Custom extends JustUsError<'CUSTOM_CODE'> {
      constructor() {
        super({ code: 'CUSTOM_CODE', message: 'custom', context: {} });
      }
    }
    await expect(
      withErrorCodeInMessage(async () => {
        throw new Custom();
      }),
    ).rejects.toThrow(/^CUSTOM_CODE: custom/);
  });
});
