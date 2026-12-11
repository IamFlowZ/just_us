import { describe, expect, it } from 'vitest';
import { assertUniqueKeys } from './bills-step.js';

describe('assertUniqueKeys (M1-13 U2: no bill is hydrated twice at once)', () => {
  it('accepts distinct keys and an empty phase', () => {
    expect(() => assertUniqueKeys('hydration', ['119-hr-1', '119-s-2'])).not.toThrow();
    expect(() => assertUniqueKeys('refresh', [])).not.toThrow();
  });

  it('throws a RangeError naming the phase and each duplicate once', () => {
    expect(() =>
      assertUniqueKeys('hydration', ['119-hr-1', '119-s-2', '119-hr-1', '119-hr-1']),
    ).toThrow(new RangeError('bills step hydration: a bill appears more than once (119-hr-1)'));
  });
});
