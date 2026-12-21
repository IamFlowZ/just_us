import { join } from 'node:path';
import { createLogger, hasErrorCode, instantClock } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { ReleaseBuildFailedError, WEB_ERROR_CODES } from '../src/server/errors.js';
import {
  FALLBACK_ORIGIN_PROBLEM,
  parseReleaseSiteInvocation,
  RELEASE_SITE_EXIT_CODES,
  type ReleaseSiteDependencies,
  type ReleaseSiteOptions,
  runReleaseSite,
} from './release-site.js';
import type { ReleaseFilesystem } from './site-release/release-filesystem.js';
import type { ReleaseManifest } from './site-release/release-manifest.js';
import type { BuiltReleaseListing } from './site-release/release-sanity.js';

const SHA = 'c'.repeat(40);
const SITE_ROOT = '/site';
const RELEASES = join(SITE_ROOT, 'releases');
const NOW = Date.parse('2026-12-19T20:00:00.000Z');
/** Every page type: home, 404, lookup (M2-09), legislators index (M2-15), methodology and a policy document (M2-03), legislator (M2-06), bill (M2-07), vote (M2-08). */
const GOOD_LISTING: BuiltReleaseListing = {
  htmlPaths: [
    '404.html',
    'index.html',
    'lookup/index.html',
    'legislators/index.html',
    'methodology/index.html',
    'methodology/contributor-license-agreement/index.html',
    'legislators/jane-doe/index.html',
    'bills/us/119/hr/1/index.html',
    'votes/us/119/1/house/1/index.html',
  ],
  hasServerEntry: true,
};

const options: ReleaseSiteOptions = {
  siteRoot: SITE_ROOT,
  force: false,
  keep: 5,
  gitRevision: SHA,
  siteOrigin: 'https://staging.example.org',
};

interface FakeState {
  current: string | undefined;
  held: boolean;
  directories: Set<string>;
  manifests: Map<string, ReleaseManifest>;
  readonly events: string[];
}

function fakeFilesystem(state: FakeState, listing: BuiltReleaseListing): ReleaseFilesystem {
  return {
    ensureReleasesDirectory: async () => RELEASES,
    readCurrentReleaseName: async () => state.current,
    readManifest: async (directory) => state.manifests.get(directory),
    writeManifest: async (directory, manifest) => {
      state.events.push(`manifest ${directory}`);
      state.manifests.set(directory, manifest);
    },
    isHeld: async () => state.held,
    removePartialReleases: async () => {
      state.events.push('remove partials');
      return [];
    },
    listBuiltRelease: async () => listing,
    removeDirectory: async (directory) => {
      state.events.push(`remove ${directory}`);
      state.directories.delete(directory);
    },
    promote: async (from, to) => {
      state.events.push(`promote ${from} -> ${to}`);
      state.directories.delete(from);
      state.directories.add(to);
      const manifest = state.manifests.get(from);
      if (manifest !== undefined) {
        state.manifests.set(to, manifest);
      }
    },
    swapCurrent: async (_root, name) => {
      state.events.push(`swap ${name}`);
      state.current = name;
    },
    listReleaseNames: async () =>
      [...state.directories].map((directory) => directory.slice(RELEASES.length + 1)),
  };
}

function setup(overrides: {
  readonly current?: ReleaseManifest;
  readonly held?: boolean;
  readonly listing?: BuiltReleaseListing;
  readonly dataVersion?: number;
  readonly buildFails?: boolean;
}) {
  const lines: string[] = [];
  const state: FakeState = {
    current: overrides.current?.releaseName,
    held: overrides.held ?? false,
    directories: new Set(
      overrides.current === undefined ? [] : [join(RELEASES, overrides.current.releaseName)],
    ),
    manifests: new Map(
      overrides.current === undefined
        ? []
        : [[join(RELEASES, overrides.current.releaseName), overrides.current]],
    ),
    events: [],
  };
  const dependencies: ReleaseSiteDependencies = {
    clock: instantClock(NOW),
    readDataVersion: async () => overrides.dataVersion ?? 0,
    buildSite: async (outDirectory) => {
      state.events.push(`build ${outDirectory}`);
      state.directories.add(outDirectory);
      if (overrides.buildFails === true) {
        throw new ReleaseBuildFailedError(1);
      }
    },
    filesystem: fakeFilesystem(state, overrides.listing ?? GOOD_LISTING),
    logger: createLogger({ destination: { write: (line: string) => lines.push(line) } }),
  };
  const logRecords = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { state, dependencies, logRecords };
}

const currentManifest: ReleaseManifest = {
  formatVersion: 1,
  releaseName: '20261219T150000Z-ccccccc',
  builtAt: '2026-12-19T15:00:00.000Z',
  gitRevision: SHA,
  siteOrigin: 'https://staging.example.org',
  dataVersion: 4,
  htmlPageCount: 2,
};

describe('runReleaseSite', () => {
  it('first run: builds into a .partial directory, writes the manifest, promotes, swaps', async () => {
    const { state, dependencies, logRecords } = setup({ dataVersion: 4 });
    expect(await runReleaseSite(options, dependencies)).toBe(RELEASE_SITE_EXIT_CODES.ok);
    const name = '20261219T200000Z-ccccccc';
    expect(state.events).toEqual([
      'remove partials',
      `build ${join(RELEASES, `${name}.partial`)}`,
      `manifest ${join(RELEASES, `${name}.partial`)}`,
      `promote ${join(RELEASES, `${name}.partial`)} -> ${join(RELEASES, name)}`,
      `swap ${name}`,
    ]);
    expect(state.manifests.get(join(RELEASES, name))).toEqual({
      formatVersion: 1,
      releaseName: name,
      builtAt: '2026-12-19T20:00:00.000Z',
      gitRevision: SHA,
      siteOrigin: 'https://staging.example.org',
      dataVersion: 4,
      htmlPageCount: GOOD_LISTING.htmlPaths.length,
    });
    expect(logRecords()).toEqual([
      expect.objectContaining({
        msg: 'site release finished',
        decision: 'build',
        reason: 'no-current-release',
        releaseName: name,
        htmlPageCount: GOOD_LISTING.htmlPaths.length,
      }),
    ]);
  });

  it('unchanged data on the same day: skips, touches nothing, logs one line', async () => {
    const { state, dependencies, logRecords } = setup({ current: currentManifest, dataVersion: 4 });
    expect(await runReleaseSite(options, dependencies)).toBe(0);
    expect(state.events).toEqual([]);
    expect(logRecords()).toEqual([
      expect.objectContaining({
        msg: 'site release finished',
        decision: 'skip',
        reason: 'unchanged',
      }),
    ]);
  });

  it('held: skips even when data changed', async () => {
    const { state, dependencies, logRecords } = setup({
      current: currentManifest,
      held: true,
      dataVersion: 9,
    });
    expect(await runReleaseSite(options, dependencies)).toBe(0);
    expect(state.events).toEqual([]);
    expect(logRecords()[0]).toMatchObject({ reason: 'held' });
  });

  it('a sanity failure removes the partial directory, keeps current, logs the code and exits 1', async () => {
    const { state, dependencies, logRecords } = setup({
      current: { ...currentManifest, htmlPageCount: 100 },
      dataVersion: 5,
    });
    expect(await runReleaseSite(options, dependencies)).toBe(RELEASE_SITE_EXIT_CODES.failure);
    expect(state.current).toBe(currentManifest.releaseName);
    expect(state.events.at(-1)).toBe(
      `remove ${join(RELEASES, '20261219T200000Z-ccccccc.partial')}`,
    );
    expect(state.events.some((event) => event.startsWith('swap'))).toBe(false);
    expect(logRecords()[0]).toMatchObject({
      msg: 'site release failed',
      code: WEB_ERROR_CODES.WEB_RELEASE_SANITY_FAILED,
    });
  });

  it('a build failure removes the partial directory and exits 1', async () => {
    const { state, dependencies, logRecords } = setup({ buildFails: true });
    expect(await runReleaseSite(options, dependencies)).toBe(1);
    expect(state.current).toBeUndefined();
    expect(state.events.at(-1)).toMatch(/^remove .*\.partial$/);
    expect(logRecords()[0]).toMatchObject({ code: WEB_ERROR_CODES.WEB_RELEASE_BUILD_FAILED });
  });

  it('prunes to --keep, never the new current', async () => {
    const { state, dependencies } = setup({ current: currentManifest, dataVersion: 5 });
    for (const day of ['10', '11', '12']) {
      state.directories.add(join(RELEASES, `202612${day}T000000Z-ccccccc`));
    }
    expect(await runReleaseSite({ ...options, keep: 2 }, dependencies)).toBe(0);
    expect([...state.directories].sort()).toEqual([
      join(RELEASES, '20261219T150000Z-ccccccc'),
      join(RELEASES, '20261219T200000Z-ccccccc'),
    ]);
  });
});

describe('parseReleaseSiteInvocation', () => {
  const environment = { JUST_US_GIT_REVISION: SHA, JUST_US_SITE_ROOT: '/app/site' };

  it('reads the defaults from the environment (the fallback origin allowed by flag)', () => {
    expect(parseReleaseSiteInvocation(['--allow-fallback-origin'], environment)).toEqual({
      kind: 'ok',
      options: {
        siteRoot: '/app/site',
        force: false,
        keep: 5,
        gitRevision: SHA,
        siteOrigin: 'https://example.invalid',
      },
      logLevel: 'info',
    });
  });

  it('refuses an unset or blank SITE_ORIGIN without --allow-fallback-origin (M2-15)', () => {
    for (const siteOrigin of [undefined, '', '  ']) {
      expect(
        parseReleaseSiteInvocation(['--force'], { ...environment, SITE_ORIGIN: siteOrigin }),
      ).toEqual({ kind: 'invalid-usage', problem: FALLBACK_ORIGIN_PROBLEM });
    }
    expect(FALLBACK_ORIGIN_PROBLEM).toContain('https://example.invalid');
  });

  it('refuses SITE_ORIGIN set to the fallback itself, which resolves the same way', () => {
    expect(
      parseReleaseSiteInvocation([], { ...environment, SITE_ORIGIN: 'https://example.invalid' }),
    ).toEqual({ kind: 'invalid-usage', problem: FALLBACK_ORIGIN_PROBLEM });
    expect(
      parseReleaseSiteInvocation(['--allow-fallback-origin'], {
        ...environment,
        SITE_ORIGIN: 'https://example.invalid',
      }),
    ).toMatchObject({ kind: 'ok', options: { siteOrigin: 'https://example.invalid' } });
  });

  it('accepts a real SITE_ORIGIN with or without the flag', () => {
    const real = { ...environment, SITE_ORIGIN: 'https://staging.example.org' };
    for (const argv of [[], ['--allow-fallback-origin']]) {
      expect(parseReleaseSiteInvocation(argv, real)).toMatchObject({
        kind: 'ok',
        options: { siteOrigin: 'https://staging.example.org' },
      });
    }
  });

  it('resolves a relative --site-root against the working directory', () => {
    const parsed = parseReleaseSiteInvocation(
      ['--site-root', 'relative/site', '--allow-fallback-origin'],
      environment,
    );
    expect(parsed.kind === 'ok' && parsed.options.siteRoot).toBe(
      join(process.cwd(), 'relative/site'),
    );
  });

  it('takes --site-root, --force, --keep and SITE_ORIGIN', () => {
    const parsed = parseReleaseSiteInvocation(['--site-root', '/tmp/s', '--force', '--keep', '3'], {
      ...environment,
      SITE_ORIGIN: 'https://staging.example.org',
    });
    expect(parsed).toMatchObject({
      kind: 'ok',
      options: {
        siteRoot: '/tmp/s',
        force: true,
        keep: 3,
        siteOrigin: 'https://staging.example.org',
      },
    });
  });

  it.each([
    [['--bogus'], environment],
    [['positional'], environment],
    [['--keep', '0'], environment],
    [['--keep', 'many'], environment],
    [[], { JUST_US_SITE_ROOT: '/app/site' }],
    [[], { ...environment, JUST_US_GIT_REVISION: 'abc' }],
    [[], { JUST_US_GIT_REVISION: SHA }],
  ])('%j with %j → invalid usage', (argv, env) => {
    expect(parseReleaseSiteInvocation(argv, env).kind).toBe('invalid-usage');
  });

  it('a malformed SITE_ORIGIN throws the typed configuration error', () => {
    let caught: unknown;
    try {
      parseReleaseSiteInvocation([], {
        ...environment,
        SITE_ORIGIN: 'http://insecure.example.org',
      });
    } catch (error) {
      caught = error;
    }
    expect(hasErrorCode(caught, WEB_ERROR_CODES.WEB_SITE_ORIGIN_INVALID)).toBe(true);
  });
});
