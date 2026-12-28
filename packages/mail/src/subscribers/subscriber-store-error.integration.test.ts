/** A database error names the address it was given; ours must not (M4-02 §5). */
import { inspect } from 'node:util';
import { subscribers } from '@just-us/db';
import { useTestDatabase } from '@just-us/db/testing';
import { createLogger } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { SubscriberStoreError } from '../errors.js';
import { insertTestSubscriber } from '../testing/subscriber-rows.js';
import { withSubscriberStoreErrors } from './subscriber-store-error.js';

const EMAIL = 'resident@example.invalid';
const TOKEN = 'unsubscribe-token-of-this-test';
const catchError = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('withSubscriberStoreErrors', () => {
  const testDatabase = useTestDatabase();

  it('a unique violation leaves no address or token, even in the log', async () => {
    await insertTestSubscriber(testDatabase.db, { email: EMAIL });
    const insert = () =>
      testDatabase.db.insert(subscribers).values({ email: EMAIL, unsubscribeToken: TOKEN });
    // The control: without the guard the address is there.
    expect(inspect(await catchError(insert()), { depth: 9 })).toContain(EMAIL);

    const error = await catchError(withSubscriberStoreErrors('insert subscriber', insert));
    expect(error).toBeInstanceOf(SubscriberStoreError);
    expect(error).toMatchObject({ operation: 'insert subscriber', databaseCode: '23505' });
    const lines: string[] = [];
    createLogger({
      level: 'trace',
      destination: { write: (line: string): void => void lines.push(line) },
    }).error({ err: error }, 'synthetic failure');
    const everything = `${lines.join('')}${inspect(error, { depth: 9 })}`;
    expect(lines).toHaveLength(1);
    expect(everything).not.toContain(EMAIL);
    expect(everything).not.toContain(TOKEN);
  });

  it('converts what it does not know, and drops a code that is not one', async () => {
    const odd = Object.assign(new RangeError(`bad ${EMAIL}`), { code: EMAIL });
    const error = await catchError(withSubscriberStoreErrors('odd', () => Promise.reject(odd)));
    expect(error).toMatchObject({ databaseCode: null });
    expect(error instanceof Error && error.cause).toBeUndefined();
    expect(inspect(error)).not.toContain(EMAIL);
    expect(inspect(error)).toContain('RangeError');
  });

  it('keeps an inner store error as it is', async () => {
    const inner = new SubscriberStoreError('inner', '40001', 'error');
    expect(await catchError(withSubscriberStoreErrors('outer', () => Promise.reject(inner)))).toBe(
      inner,
    );
  });
});
