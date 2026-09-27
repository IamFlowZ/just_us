import { describe, expect, it } from 'vitest';
import { hasErrorCode, isJustUsError, JustUsError, SHARED_ERROR_CODES } from './just-us-error.js';

const EXAMPLE_ERROR_CODES = { EXAMPLE_SESSION_NOT_FOUND: 'EXAMPLE_SESSION_NOT_FOUND' } as const;

class SessionNotFoundError extends JustUsError<
  typeof EXAMPLE_ERROR_CODES.EXAMPLE_SESSION_NOT_FOUND
> {
  readonly session: string;

  constructor(session: string, cause?: unknown) {
    super({
      code: EXAMPLE_ERROR_CODES.EXAMPLE_SESSION_NOT_FOUND,
      message: `Session ${session} not found`,
      cause,
      context: { session },
    });
    this.session = session;
  }
}

describe('JustUsError', () => {
  it('names the concrete subclass and carries the stable code', () => {
    const error = new SessionNotFoundError('2026');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('SessionNotFoundError');
    expect(error.code).toBe('EXAMPLE_SESSION_NOT_FOUND');
    expect(error.message).toBe('Session 2026 not found');
    expect(error.stack).toContain('SessionNotFoundError');
  });

  it('keeps the cause when given and omits it otherwise', () => {
    const root = new TypeError('fetch failed');
    expect(new SessionNotFoundError('2026', root).cause).toBe(root);
    expect('cause' in new SessionNotFoundError('2026')).toBe(false);
  });

  it('freezes a copy of the context', () => {
    const context = { session: '2026' };
    const error = new JustUsError({ code: 'X', message: 'm', context });
    expect(Object.isFrozen(error.context)).toBe(true);
    expect(error.context).toEqual({ session: '2026' });
    expect(error.context).not.toBe(context);
    expect(new JustUsError({ code: 'X', message: 'm' }).context).toEqual({});
  });
});

describe('isJustUsError / hasErrorCode', () => {
  it('recognises subclasses and matches exact codes only', () => {
    const error = new SessionNotFoundError('2026');
    expect(isJustUsError(error)).toBe(true);
    expect(isJustUsError(new Error('plain'))).toBe(false);
    expect(isJustUsError({ code: 'EXAMPLE_SESSION_NOT_FOUND' })).toBe(false);
    expect(hasErrorCode(error, EXAMPLE_ERROR_CODES.EXAMPLE_SESSION_NOT_FOUND)).toBe(true);
    expect(hasErrorCode(error, SHARED_ERROR_CODES.ENV_INVALID)).toBe(false);
    expect(hasErrorCode('EXAMPLE_SESSION_NOT_FOUND', 'EXAMPLE_SESSION_NOT_FOUND')).toBe(false);
  });
});
