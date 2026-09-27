import { describe, expect, it } from 'vitest';
import { expectConstraintViolation, findPostgresError } from './postgres-errors.js';

function postgresError(code: string, constraint?: string): Error {
  const error = new Error('violates something') as Error & { code: string; constraint?: string };
  error.code = code;
  if (constraint !== undefined) {
    error.constraint = constraint;
  }
  return error;
}

describe('findPostgresError', () => {
  it('returns undefined for errors without a SQLSTATE', () => {
    expect(findPostgresError(new Error('plain'))).toBeUndefined();
    expect(findPostgresError(undefined)).toBeUndefined();
    expect(findPostgresError({ code: 'ECONNREFUSED', message: 'refused' })).toBeUndefined();
  });

  it('finds the Postgres error through a wrapping error chain', () => {
    const wrapped = new Error('Failed query', { cause: postgresError('23505', 'some_unique') });
    expect(findPostgresError(wrapped)).toEqual({
      code: '23505',
      constraint: 'some_unique',
      message: 'violates something',
    });
  });
});

describe('expectConstraintViolation', () => {
  it('passes when the named constraint fired', async () => {
    const failing = Promise.reject(
      new Error('Failed query', { cause: postgresError('23514', 'my_check') }),
    );
    await expect(expectConstraintViolation(failing, 'my_check')).resolves.toMatchObject({
      code: '23514',
    });
  });

  it('fails when the query succeeds', async () => {
    await expect(expectConstraintViolation(Promise.resolve(1), 'my_check')).rejects.toThrow(
      /query succeeded/,
    );
  });

  it('fails when another constraint fired', async () => {
    const failing = Promise.reject(postgresError('23505', 'other_unique'));
    await expect(expectConstraintViolation(failing, 'my_check')).rejects.toThrow(
      /got SQLSTATE 23505 on "other_unique"/,
    );
  });

  it('fails when the error is not from Postgres', async () => {
    await expect(
      expectConstraintViolation(Promise.reject(new TypeError('boom')), 'my_check'),
    ).rejects.toThrow(/Expected a Postgres error but got: TypeError: boom/);
  });
});
