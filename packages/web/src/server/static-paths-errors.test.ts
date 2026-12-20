import { describe, expect, it } from 'vitest';
import { WebStoredDataInvalidError } from './errors.js';
import { withErrorCodeInMessage } from './static-paths-errors.js';

describe('withErrorCodeInMessage', () => {
  it('returns the result of work that succeeds', async () => {
    await expect(withErrorCodeInMessage(async () => 42)).resolves.toBe(42);
  });

  it('puts the code of a project error at the start of the message, keeping the original as cause', async () => {
    const original = new WebStoredDataInvalidError(
      { table: 'legislators', naturalKey: 'andy-zay', column: 'website_url' },
      'not http',
    );
    const thrown = await withErrorCodeInMessage(async () => {
      throw original;
    }).catch((error: unknown) => error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(`WEB_STORED_DATA_INVALID: ${original.message}`);
    expect((thrown as Error).cause).toBe(original);
  });

  it('lets any other error through unchanged', async () => {
    const original = new RangeError('bad date');
    await expect(
      withErrorCodeInMessage(async () => {
        throw original;
      }),
    ).rejects.toBe(original);
  });
});
