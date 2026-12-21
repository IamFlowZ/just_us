import { describe, expect, it } from 'vitest';
import { PAGE_TYPE_NAMES, PAGE_TYPES } from '../../src/server/page-types.js';
import type { ReleaseManifest } from './release-manifest.js';
import { type BuiltReleaseListing, checkReleaseSanity } from './release-sanity.js';

/**
 * One representative path per page type, read from the table itself so the test keeps up as
 * M2-06..09 add types: the regex source with anchors and escapes removed is a matching path for
 * every literal pattern; patterns with wildcards are listed explicitly below.
 */
const SAMPLE_PATHS: Readonly<Record<string, string>> = {
  home: 'index.html',
  notFound: '404.html',
  legislatorIndex: 'legislators/index.html',
  methodology: 'methodology/index.html',
  policyDocument: 'methodology/trademark-policy/index.html',
  legislator: 'legislators/jane-doe/index.html',
  bill: 'bills/us/119/hr/1/index.html',
  vote: 'votes/us/119/1/house/1/index.html',
  lookup: 'lookup/index.html',
};

function samplePathFor(name: (typeof PAGE_TYPE_NAMES)[number]): string {
  const sample = SAMPLE_PATHS[name];
  if (sample === undefined || !PAGE_TYPES[name].builtPathPattern.test(sample)) {
    throw new Error(`add a matching sample path for page type "${name}" to this test`);
  }
  return sample;
}

const completeListing: BuiltReleaseListing = {
  htmlPaths: PAGE_TYPE_NAMES.map(samplePathFor),
  hasServerEntry: true,
};

const previous = (htmlPageCount: number): ReleaseManifest => ({
  formatVersion: 1,
  releaseName: '20261219T150000Z-aaaaaaa',
  builtAt: '2026-12-19T15:00:00.000Z',
  gitRevision: 'a'.repeat(40),
  siteOrigin: 'https://staging.example.org',
  dataVersion: 3,
  htmlPageCount,
});

describe('checkReleaseSanity', () => {
  it('accepts a release with every page type and no previous release', () => {
    expect(checkReleaseSanity(completeListing, undefined)).toEqual([]);
  });

  it('reports a missing index.html (and the home page type with it)', () => {
    const violations = checkReleaseSanity(
      {
        ...completeListing,
        htmlPaths: completeListing.htmlPaths.filter((p) => p !== 'index.html'),
      },
      undefined,
    );
    expect(violations).toContain('client/index.html is missing');
    expect(violations).toContain('no page of type "home" was built');
  });

  it('reports a missing 404.html', () => {
    expect(
      checkReleaseSanity(
        {
          ...completeListing,
          htmlPaths: completeListing.htmlPaths.filter((p) => p !== '404.html'),
        },
        undefined,
      ),
    ).toContain('client/404.html is missing');
  });

  it('refuses a release without the legislators index (M2-15)', () => {
    expect(
      checkReleaseSanity(
        {
          ...completeListing,
          htmlPaths: completeListing.htmlPaths.filter((p) => p !== 'legislators/index.html'),
        },
        undefined,
      ),
    ).toEqual(['no page of type "legislatorIndex" was built']);
  });

  it('reports a missing server entry', () => {
    expect(checkReleaseSanity({ ...completeListing, hasServerEntry: false }, undefined)).toEqual([
      'server/entry.mjs is missing',
    ]);
  });

  it.each(PAGE_TYPE_NAMES)('reports a release with no page of type %s', (name) => {
    const htmlPaths = completeListing.htmlPaths.filter(
      (path) => !PAGE_TYPES[name].builtPathPattern.test(path),
    );
    expect(checkReleaseSanity({ ...completeListing, htmlPaths }, undefined)).toContain(
      `no page of type "${name}" was built`,
    );
  });

  it('refuses fewer than half the previous release’s pages', () => {
    const count = completeListing.htmlPaths.length;
    expect(checkReleaseSanity(completeListing, previous(count * 2 + 1))).toEqual([
      `only ${count} HTML pages were built, fewer than half of release 20261219T150000Z-aaaaaaa's ${count * 2 + 1}`,
    ]);
  });

  it('accepts exactly half the previous release’s pages', () => {
    expect(
      checkReleaseSanity(completeListing, previous(completeListing.htmlPaths.length * 2)),
    ).toEqual([]);
  });

  it('an empty build reports every rule', () => {
    expect(checkReleaseSanity({ htmlPaths: [], hasServerEntry: false }, previous(10)).length).toBe(
      2 + 1 + PAGE_TYPE_NAMES.length + 1,
    );
  });
});
