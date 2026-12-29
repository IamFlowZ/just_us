import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDigestSignupOpen, resolveDigestSignup } from './digest-signup-switch.js';

describe('resolveDigestSignup', () => {
  it.each([
    [undefined, false],
    ['', false],
    [' ', false],
    ['false', false],
    ['true', true],
    [' true ', true],
  ])('%j: open is %s', (value, isOpen) => {
    expect(resolveDigestSignup(value)).toEqual({ kind: 'configured', isOpen });
  });

  it.each(['yes', '1', 'TRUE', 'open'])('refuses %j, so a typing mistake cannot pass', (value) => {
    expect(resolveDigestSignup(value)).toEqual({
      kind: 'invalid',
      problem: 'DIGEST_SIGNUP_OPEN must be true, false or blank',
    });
  });
});

describe('isDigestSignupOpen', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is closed unless the build says otherwise', () => {
    expect(isDigestSignupOpen()).toBe(false);
    vi.stubGlobal('__DIGEST_SIGNUP_OPEN__', false);
    expect(isDigestSignupOpen()).toBe(false);
    vi.stubGlobal('__DIGEST_SIGNUP_OPEN__', true);
    expect(isDigestSignupOpen()).toBe(true);
  });
});
