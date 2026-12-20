import { describe, expect, it } from 'vitest';
import {
  choosePrunableReleases,
  RELEASE_NAME_PATTERN,
  RELEASES_KEPT,
  releaseName,
} from './release-names.js';

const SHA = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';

describe('releaseName', () => {
  it('is the UTC instant then the first 7 hex digits of the revision', () => {
    expect(releaseName(new Date('2026-12-19T22:15:00.123Z'), SHA)).toBe('20261219T221500Z-1a2b3c4');
  });

  it('matches RELEASE_NAME_PATTERN and sorts by time', () => {
    const earlier = releaseName(new Date('2026-12-19T23:59:59Z'), SHA);
    const later = releaseName(new Date('2026-12-20T00:00:00Z'), SHA);
    expect(earlier).toMatch(RELEASE_NAME_PATTERN);
    expect(earlier < later).toBe(true);
  });

  it.each(['XYZ', '1A2B3C4', '12345', ''])('refuses the revision %j', (revision) => {
    expect(() => releaseName(new Date(), revision)).toThrow(RangeError);
  });

  it('refuses an invalid date', () => {
    expect(() => releaseName(new Date('nope'), SHA)).toThrow(RangeError);
  });
});

describe('RELEASE_NAME_PATTERN', () => {
  it.each([
    ['20261219T221500Z-1a2b3c4', true],
    ['20261219T221500Z-1a2b3c4.partial', false],
    ['current', false],
    ['20261219T221500Z-1A2B3C4', false],
    ['../20261219T221500Z-1a2b3c4', false],
  ])('%j → %s', (name, matches) => {
    expect(RELEASE_NAME_PATTERN.test(name)).toBe(matches);
  });
});

describe('choosePrunableReleases', () => {
  const names = [1, 2, 3, 4, 5, 6, 7].map((day) => `2026120${day}T000000Z-aaaaaaa`);

  it('keeps the newest five by default and returns the rest oldest first', () => {
    expect(choosePrunableReleases(names, names[6], RELEASES_KEPT)).toEqual([names[0], names[1]]);
  });

  it('never removes current, even when it is old', () => {
    expect(choosePrunableReleases(names, names[0], 5)).toEqual([names[1]]);
  });

  it('ignores partial directories and foreign names', () => {
    expect(
      choosePrunableReleases(
        ['20261201T000000Z-aaaaaaa.partial', 'lost+found', 'current', ...names.slice(0, 2)],
        undefined,
        1,
      ),
    ).toEqual([names[0]]);
  });

  it('removes nothing when there are no more than `keep`', () => {
    expect(choosePrunableReleases(names.slice(0, 3), undefined, 5)).toEqual([]);
  });

  it('refuses keep < 1', () => {
    expect(() => choosePrunableReleases(names, undefined, 0)).toThrow(RangeError);
  });
});
