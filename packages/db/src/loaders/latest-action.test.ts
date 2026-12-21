import { describe, expect, it } from 'vitest';
import {
  compareCodePoints,
  type LatestActionCandidate,
  selectLatestAction,
} from './latest-action.js';

function action(
  sequence: number,
  actedOn: string,
  sourceKey = `order:${sequence}`,
): LatestActionCandidate & { readonly actedAt: Date | null } {
  return { sequence, actedOn, description: `action ${sequence}`, sourceKey, actedAt: null };
}

describe('selectLatestAction (M2-18 U1)', () => {
  it('returns undefined for an empty set', () => {
    expect(selectLatestAction([], 'highest-sequence')).toBeUndefined();
    expect(selectLatestAction([], 'lowest-sequence')).toBeUndefined();
  });

  it('the newest date beats any sequence, whichever the tie-break', () => {
    // HB 1001 (2026) shape: the last action by order is older than an earlier-ordered one.
    const actions = [action(24, '2026-03-04'), action(25, '2026-02-27'), action(1, '2026-01-06')];
    expect(selectLatestAction(actions, 'highest-sequence')?.sequence).toBe(24);
    expect(selectLatestAction(actions, 'lowest-sequence')?.sequence).toBe(24);
  });

  it('same day: highest-sequence picks the higher, lowest-sequence the lower', () => {
    const actions = [action(1, '2026-05-29'), action(2, '2026-05-29'), action(3, '2026-05-01')];
    expect(selectLatestAction(actions, 'highest-sequence')?.sequence).toBe(2);
    expect(selectLatestAction(actions, 'lowest-sequence')?.sequence).toBe(1);
  });

  it('same day and sequence: the lowest sourceKey in code-unit order, whatever the input order', () => {
    const lower = action(5, '2026-02-02', 'B');
    const higher = action(5, '2026-02-02', 'a');
    expect(selectLatestAction([higher, lower], 'highest-sequence')).toBe(lower);
    expect(selectLatestAction([lower, higher], 'lowest-sequence')).toBe(lower);
  });

  it('ignores actedAt (a later time on an older-sequence action does not win)', () => {
    const early = { ...action(2, '2026-04-01'), actedAt: new Date('2026-04-01T09:00:00Z') };
    const late = { ...action(1, '2026-04-01'), actedAt: new Date('2026-04-01T18:00:00Z') };
    expect(selectLatestAction([early, late], 'highest-sequence')).toBe(early);
  });

  it('returns the element itself (identity), so callers keep their own fields', () => {
    const only = action(1, '2026-01-01');
    expect(selectLatestAction([only], 'lowest-sequence')).toBe(only);
  });
});

describe('compareCodePoints (= collate "C" on UTF-8, M2-18 D1)', () => {
  it('orders an astral character after a high BMP one, as UTF-8 bytes do (UTF-16 would not)', () => {
    const astral = '\u{1F600}';
    const highBmp = '\uFF5E';
    expect(astral < highBmp).toBe(true); // UTF-16 code units: surrogate 0xD83D < 0xFF5E
    expect(compareCodePoints(astral, highBmp)).toBe(1);
    expect(Buffer.compare(Buffer.from(astral), Buffer.from(highBmp))).toBe(1);
  });

  it('agrees with UTF-8 byte order on a mixed set and treats a prefix as smaller', () => {
    const keys = ['b', 'a', '\u{10000}', '\uE000', 'ab', '\u00E9', ''];
    const byCodePoint = keys.toSorted(compareCodePoints);
    const byBytes = keys.toSorted((left, right) =>
      Buffer.compare(Buffer.from(left), Buffer.from(right)),
    );
    expect(byCodePoint).toEqual(byBytes);
    expect(compareCodePoints('a', 'a')).toBe(0);
  });

  it('selectLatestAction breaks a full tie by code point', () => {
    const astral = action(5, '2026-02-02', '\u{1F600}');
    const highBmp = action(5, '2026-02-02', '\uFF5E');
    expect(selectLatestAction([astral, highBmp], 'highest-sequence')).toBe(highBmp);
  });
});
