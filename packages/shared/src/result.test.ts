import { describe, expect, it } from 'vitest';
import { err, isErr, isOk, ok, type Result, unwrapOrThrow } from './result.js';

class LookupFailedError extends Error {}

describe('ok / err', () => {
  it('builds frozen, discriminated arms', () => {
    const success = ok(42);
    const failure = err('no-match');
    expect(success).toEqual({ ok: true, value: 42 });
    expect(failure).toEqual({ ok: false, error: 'no-match' });
    expect(Object.isFrozen(success)).toBe(true);
    expect(Object.isFrozen(failure)).toBe(true);
  });

  it('narrows with isOk / isErr', () => {
    const results: readonly Result<number, string>[] = [ok(1), err('x')];
    expect(results.filter(isOk).map((result) => result.value)).toEqual([1]);
    expect(results.filter(isErr).map((result) => result.error)).toEqual(['x']);
  });
});

describe('unwrapOrThrow', () => {
  it('returns the value of an Ok', () => {
    expect(unwrapOrThrow(ok('value'))).toBe('value');
    expect(unwrapOrThrow(ok('value'), () => new Error('unused'))).toBe('value');
  });

  it('throws the Err value itself when it is an Error', () => {
    const failure = new LookupFailedError('nope');
    const result: Result<string, LookupFailedError> = err(failure);
    expect(() => unwrapOrThrow(result)).toThrow(failure);
  });

  it('throws the mapped error when a mapper is given', () => {
    const result: Result<string, { readonly reason: string }> = err({ reason: 'ambiguous' });
    expect(() =>
      unwrapOrThrow(result, (error) => new LookupFailedError(`lookup failed: ${error.reason}`)),
    ).toThrow('lookup failed: ambiguous');
  });

  it('refuses a non-Error Err value from an untyped caller instead of throwing a bare value', () => {
    const untyped = err('plain string') as unknown as Result<string, Error>;
    expect(() => unwrapOrThrow(untyped)).toThrow(TypeError);
  });
});
