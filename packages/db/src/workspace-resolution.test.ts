import { assertNever } from '@just-us/shared';
import { describe, expect, it } from 'vitest';

// Proves that workspace packages resolve to TypeScript sources through the `development`
// export condition in both vitest and `tsc -b`. Remove once real cross-package tests exist.
describe('workspace resolution', () => {
  it('imports @just-us/shared without a build step', () => {
    expect(() => assertNever('x' as never)).toThrow();
  });
});
