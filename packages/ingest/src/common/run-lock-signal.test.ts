import { describe, expect, it } from 'vitest';
import { IngestRunLockLostError } from './errors.js';
import { throwIfRunLockLost } from './run-lock-signal.js';

const LOCK_KEY = 0x4a55_0106;

describe('throwIfRunLockLost', () => {
  it('does nothing without a signal (a dry run takes no lock)', () => {
    expect(() => throwIfRunLockLost(undefined)).not.toThrow();
  });

  it('does nothing while the lock is held', () => {
    expect(() => throwIfRunLockLost(new AbortController().signal)).not.toThrow();
  });

  it('throws the lost-lock reason itself once the signal aborts', () => {
    const controller = new AbortController();
    const lost = new IngestRunLockLostError(LOCK_KEY, new Error('Connection terminated'));
    controller.abort(lost);
    expect(() => throwIfRunLockLost(controller.signal)).toThrow(lost);
  });
});
