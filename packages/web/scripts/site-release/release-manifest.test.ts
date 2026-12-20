import { hasErrorCode } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES } from '../../src/server/errors.js';
import { parseReleaseManifest, type ReleaseManifest } from './release-manifest.js';

const valid: ReleaseManifest = {
  formatVersion: 1,
  releaseName: '20261219T150000Z-aaaaaaa',
  builtAt: '2026-12-19T15:00:00.000Z',
  gitRevision: 'a'.repeat(40),
  siteOrigin: 'https://staging.example.org',
  dataVersion: 3,
  htmlPageCount: 120,
};

function errorOf(text: string): unknown {
  try {
    parseReleaseManifest('20261219T150000Z-aaaaaaa', text);
  } catch (error) {
    return error;
  }
  throw new Error('expected parseReleaseManifest to throw');
}

describe('parseReleaseManifest', () => {
  it('round-trips a valid manifest', () => {
    expect(parseReleaseManifest(valid.releaseName, JSON.stringify(valid))).toEqual(valid);
  });

  it('names the invalid fields', () => {
    const error = errorOf(JSON.stringify({ ...valid, dataVersion: -1, gitRevision: 'abc' }));
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_RELEASE_MANIFEST_INVALID)).toBe(true);
    expect(String(error)).toContain('dataVersion');
    expect(String(error)).toContain('gitRevision');
  });

  it('refuses unknown keys and other format versions', () => {
    expect(
      hasErrorCode(
        errorOf(JSON.stringify({ ...valid, extra: true })),
        WEB_ERROR_CODES.WEB_RELEASE_MANIFEST_INVALID,
      ),
    ).toBe(true);
    expect(String(errorOf(JSON.stringify({ ...valid, formatVersion: 2 })))).toContain(
      'formatVersion',
    );
  });

  it('refuses unparsable JSON', () => {
    expect(
      hasErrorCode(errorOf('{"formatVersion":'), WEB_ERROR_CODES.WEB_RELEASE_MANIFEST_INVALID),
    ).toBe(true);
  });
});
