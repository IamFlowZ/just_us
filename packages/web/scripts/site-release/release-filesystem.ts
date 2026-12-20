/**
 * The release CLI's filesystem edge (M2-10 §4.3). Layout under the site root:
 *
 *   releases/<name>/{client,server,release.json}
 *   releases/<name>.partial/      a build in progress (or a crashed one)
 *   current -> releases/<name>    relative link, swapped atomically (symlink + rename)
 *   HOLD                          rollback pin: timers skip until the next deploy
 */
import { access, mkdir, readdir, readlink, rename, rm, symlink } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import {
  type ReleaseManifest,
  readReleaseManifest,
  writeReleaseManifest,
} from './release-manifest.js';
import { PARTIAL_RELEASE_SUFFIX } from './release-names.js';
import type { BuiltReleaseListing } from './release-sanity.js';

export const SITE_LAYOUT = {
  releasesDirectory: 'releases',
  currentLink: 'current',
  holdFile: 'HOLD',
  clientDirectory: 'client',
  serverEntry: join('server', 'entry.mjs'),
} as const;

export interface ReleaseFilesystem {
  /** `releases/` under the site root (created if missing). */
  readonly ensureReleasesDirectory: (siteRoot: string) => Promise<string>;
  /** The release `current` points at, or undefined when there is no link yet. */
  readonly readCurrentReleaseName: (siteRoot: string) => Promise<string | undefined>;
  readonly readManifest: (releaseDirectory: string) => Promise<ReleaseManifest | undefined>;
  readonly writeManifest: (releaseDirectory: string, manifest: ReleaseManifest) => Promise<void>;
  readonly isHeld: (siteRoot: string) => Promise<boolean>;
  /** Removes every `releases/*.partial` left by a crashed build; returns their names. */
  readonly removePartialReleases: (siteRoot: string) => Promise<readonly string[]>;
  readonly listBuiltRelease: (releaseDirectory: string) => Promise<BuiltReleaseListing>;
  readonly removeDirectory: (directory: string) => Promise<void>;
  /** rename(2): `<name>.partial` → `<name>`. */
  readonly promote: (fromDirectory: string, toDirectory: string) => Promise<void>;
  /** Points `current` at `releases/<name>` atomically: a reader never sees a missing link. */
  readonly swapCurrent: (siteRoot: string, releaseName: string) => Promise<void>;
  readonly listReleaseNames: (siteRoot: string) => Promise<readonly string[]>;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw error;
  }
}

async function readCurrentReleaseName(siteRoot: string): Promise<string | undefined> {
  try {
    return basename(await readlink(join(siteRoot, SITE_LAYOUT.currentLink)));
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw error;
  }
}

async function listReleaseNames(siteRoot: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(join(siteRoot, SITE_LAYOUT.releasesDirectory), {
      withFileTypes: true,
    });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
}

async function removePartialReleases(siteRoot: string): Promise<readonly string[]> {
  const partials = (await listReleaseNames(siteRoot)).filter((name) =>
    name.endsWith(PARTIAL_RELEASE_SUFFIX),
  );
  await Promise.all(
    partials.map((name) =>
      rm(join(siteRoot, SITE_LAYOUT.releasesDirectory, name), { recursive: true, force: true }),
    ),
  );
  return partials;
}

async function listBuiltRelease(releaseDirectory: string): Promise<BuiltReleaseListing> {
  const clientDirectory = join(releaseDirectory, SITE_LAYOUT.clientDirectory);
  const entries = (await exists(clientDirectory))
    ? await readdir(clientDirectory, { recursive: true, withFileTypes: true })
    : [];
  const htmlPaths = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.html'))
    .map((entry) =>
      relative(clientDirectory, join(entry.parentPath, entry.name)).split(sep).join('/'),
    )
    .sort();
  return {
    htmlPaths,
    hasServerEntry: await exists(join(releaseDirectory, SITE_LAYOUT.serverEntry)),
  };
}

async function swapCurrent(siteRoot: string, releaseName: string): Promise<void> {
  const temporaryLink = join(siteRoot, `${SITE_LAYOUT.currentLink}.${process.pid}`);
  await rm(temporaryLink, { force: true });
  // Relative, so the link resolves the same inside the containers (/app/site) and on the host.
  await symlink(join(SITE_LAYOUT.releasesDirectory, releaseName), temporaryLink);
  await rename(temporaryLink, join(siteRoot, SITE_LAYOUT.currentLink));
}

/** The real filesystem. */
export function createNodeReleaseFilesystem(): ReleaseFilesystem {
  return {
    ensureReleasesDirectory: async (siteRoot) => {
      const directory = join(siteRoot, SITE_LAYOUT.releasesDirectory);
      await mkdir(directory, { recursive: true });
      return directory;
    },
    readCurrentReleaseName,
    readManifest: readReleaseManifest,
    writeManifest: writeReleaseManifest,
    isHeld: (siteRoot) => exists(join(siteRoot, SITE_LAYOUT.holdFile)),
    removePartialReleases,
    listBuiltRelease,
    removeDirectory: (directory) => rm(directory, { recursive: true, force: true }),
    promote: (fromDirectory, toDirectory) => rename(fromDirectory, toDirectory),
    swapCurrent,
    listReleaseNames,
  };
}
