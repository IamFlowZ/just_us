import { describe, expect, it } from 'vitest';
import { DIGEST_CAPTURES } from '../captures.js';
import { FIXTURE_WINDOW, fixtureRecords } from '../testing/digest-fixtures.js';
import { type ReleaseDirectoryState, summarizeReleases } from './releases.js';

const manifest = (releaseName: string, builtAt: string) => ({
  formatVersion: 1,
  releaseName,
  builtAt,
  gitRevision: '6'.repeat(40),
  htmlPageCount: 4_612,
});
const site = (overrides: Partial<ReleaseDirectoryState> = {}): ReleaseDirectoryState => ({
  manifests: [],
  currentReleaseName: null,
  held: false,
  ...overrides,
});

describe('summarizeReleases', () => {
  it('adds manifests of forced releases to the journal, once each', async () => {
    const section = summarizeReleases(
      await fixtureRecords(DIGEST_CAPTURES.releases),
      site({
        manifests: [
          manifest('20261227T090008Z-6ab14a7', '2026-12-27T09:00:08.000Z'),
          manifest('20261225T150000Z-6ab14a7', '2026-12-25T15:00:00.000Z'),
          manifest('20261228T090011Z-6ab14a7', '2026-12-28T09:00:11.000Z'),
        ],
        currentReleaseName: '20261228T090011Z-6ab14a7',
      }),
      FIXTURE_WINDOW,
    );
    expect(section).toEqual({
      ok: true,
      value: {
        built: 3,
        failed: 1,
        current: {
          name: '20261228T090011Z-6ab14a7',
          builtAt: '2026-12-28T09:00:11.000Z',
          htmlPageCount: 4_612,
        },
        held: false,
      },
    });
  });

  it('reports no current release and a hold', () => {
    expect(summarizeReleases([], site({ held: true }), FIXTURE_WINDOW)).toEqual({
      ok: true,
      value: { built: 0, failed: 0, current: null, held: true },
    });
  });

  it('refuses a manifest it cannot read', () => {
    expect(summarizeReleases([], site({ manifests: [{}] }), FIXTURE_WINDOW)).toEqual({
      ok: false,
      error: 'site-unreadable',
    });
  });
});
