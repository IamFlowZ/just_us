import { describe, expect, it } from 'vitest';
import type { ReleaseManifest } from './release-manifest.js';
import { decideRebuild, displayDayOf, type RebuildInputs } from './release-plan.js';

const SHA = 'a'.repeat(40);
const ORIGIN = 'https://staging.example.org';

const manifest: ReleaseManifest = {
  formatVersion: 1,
  releaseName: '20261219T150000Z-aaaaaaa',
  // 10:00 in Indianapolis (EST, UTC-5).
  builtAt: '2026-12-19T15:00:00.000Z',
  gitRevision: SHA,
  siteOrigin: ORIGIN,
  dataVersion: 10,
  htmlPageCount: 100,
};

const inputs: RebuildInputs = {
  current: manifest,
  held: false,
  force: false,
  dataVersion: 10,
  gitRevision: SHA,
  siteOrigin: ORIGIN,
  now: new Date('2026-12-19T20:00:00.000Z'),
};

describe('decideRebuild precedence', () => {
  it('force → build forced, even when held', () => {
    expect(decideRebuild({ ...inputs, force: true, held: true })).toEqual({
      kind: 'build',
      reason: 'forced',
    });
  });

  it('held alone → skip held, even when data changed', () => {
    expect(decideRebuild({ ...inputs, held: true, dataVersion: 99 })).toEqual({
      kind: 'skip',
      reason: 'held',
    });
  });

  it('no current release → build', () => {
    expect(decideRebuild({ ...inputs, current: undefined })).toEqual({
      kind: 'build',
      reason: 'no-current-release',
    });
  });

  it('a different revision → code-changed (before origin and data)', () => {
    expect(
      decideRebuild({
        ...inputs,
        gitRevision: 'b'.repeat(40),
        siteOrigin: 'https://x.org',
        dataVersion: 11,
      }),
    ).toEqual({ kind: 'build', reason: 'code-changed' });
  });

  it('a different origin → origin-changed (before data)', () => {
    expect(decideRebuild({ ...inputs, siteOrigin: 'https://x.org', dataVersion: 11 })).toEqual({
      kind: 'build',
      reason: 'origin-changed',
    });
  });

  it('a greater data version → data-changed', () => {
    expect(decideRebuild({ ...inputs, dataVersion: 11 })).toEqual({
      kind: 'build',
      reason: 'data-changed',
    });
  });

  it.each([10, 9, 0])(
    'data version %i (equal or lower) on the same day → skip unchanged',
    (version) => {
      expect(decideRebuild({ ...inputs, dataVersion: version })).toEqual({
        kind: 'skip',
        reason: 'unchanged',
      });
    },
  );
});

describe('decideRebuild daily refresh across Indianapolis midnight', () => {
  const builtLateEvening: ReleaseManifest = { ...manifest, builtAt: '2026-12-20T04:00:00.000Z' }; // 23:00 Dec 19 EST

  it('04:59Z on Dec 20 is still Dec 19 in Indianapolis (winter, UTC-5) → skip', () => {
    expect(
      decideRebuild({
        ...inputs,
        current: builtLateEvening,
        now: new Date('2026-12-20T04:59:00Z'),
      }),
    ).toEqual({ kind: 'skip', reason: 'unchanged' });
  });

  it('05:01Z on Dec 20 is Dec 20 in Indianapolis → daily-refresh', () => {
    expect(
      decideRebuild({
        ...inputs,
        current: builtLateEvening,
        now: new Date('2026-12-20T05:01:00Z'),
      }),
    ).toEqual({ kind: 'build', reason: 'daily-refresh' });
  });

  it('in summer (EDT, UTC-4) midnight is 04:00Z', () => {
    const builtSummer: ReleaseManifest = { ...manifest, builtAt: '2026-07-01T03:30:00.000Z' }; // 23:30 Jun 30 EDT
    expect(displayDayOf(new Date('2026-07-01T03:59:00Z'))).toBe('2026-06-30');
    expect(
      decideRebuild({ ...inputs, current: builtSummer, now: new Date('2026-07-01T04:01:00Z') }),
    ).toEqual({ kind: 'build', reason: 'daily-refresh' });
  });

  it('on the DST change day (Nov 1 2026) the day boundary still follows local time', () => {
    // 2026-11-01 01:30 EDT = 05:30Z; clocks fall back at 06:00Z; 23:30 EST = 2026-11-02T04:30Z.
    const builtMorning: ReleaseManifest = { ...manifest, builtAt: '2026-11-01T05:30:00.000Z' };
    expect(
      decideRebuild({ ...inputs, current: builtMorning, now: new Date('2026-11-02T04:30:00Z') }),
    ).toEqual({ kind: 'skip', reason: 'unchanged' });
    expect(
      decideRebuild({ ...inputs, current: builtMorning, now: new Date('2026-11-02T05:00:00Z') }),
    ).toEqual({ kind: 'build', reason: 'daily-refresh' });
  });
});
