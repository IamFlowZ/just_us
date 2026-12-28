/** Reads the site directory the jobs container mounts (`JUST_US_SITE_ROOT`): releases, `current`, HOLD. */
import { access, readdir, readFile, readlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isMissingFileError } from './captures.js';
import { isCanonicalPath } from './digest-text.js';

/** The published site, as the digest needs it. */
export interface PublishedSiteReader {
  /** Every kept release's release.json, unparsed. */
  readonly releaseManifests: () => Promise<readonly unknown[]>;
  readonly currentReleaseName: () => Promise<string | null>;
  /** A rollback pinned the release. */
  readonly isHeld: () => Promise<boolean>;
  /** The candidates that are pages (client/<path>/index.html) of the current release. */
  readonly publishedPathsAmong: (candidates: readonly string[]) => Promise<ReadonlySet<string>>;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

async function readManifest(path: string): Promise<readonly unknown[]> {
  if (!(await exists(path))) {
    // A build in progress (`<name>.partial`) has none yet.
    return [];
  }
  return [JSON.parse(await readFile(path, 'utf8'))];
}

/** The site under `siteRoot`. */
export function openPublishedSite(siteRoot: string): PublishedSiteReader {
  const releasesDirectory = join(siteRoot, 'releases');
  return Object.freeze<PublishedSiteReader>({
    releaseManifests: async () => {
      const names = await readdir(releasesDirectory);
      const manifests = await Promise.all(
        names.map((name) => readManifest(join(releasesDirectory, name, 'release.json'))),
      );
      return manifests.flat();
    },
    currentReleaseName: async () => {
      try {
        return basename(await readlink(join(siteRoot, 'current')));
      } catch (error) {
        if (isMissingFileError(error)) {
          return null;
        }
        throw error;
      }
    },
    isHeld: () => exists(join(siteRoot, 'HOLD')),
    publishedPathsAmong: async (candidates) => {
      const checked = await Promise.all(
        candidates
          .filter(isCanonicalPath)
          .map(async (path) =>
            (await exists(join(siteRoot, 'current', 'client', path, 'index.html'))) ? [path] : [],
          ),
      );
      return new Set(checked.flat());
    },
  });
}
