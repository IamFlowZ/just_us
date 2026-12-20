/**
 * `release.json`: what a release was built from. Written last into a partial directory, so a
 * release-shaped directory always has one.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { formatSchemaIssuePath } from '@just-us/shared';
import { z } from 'zod';
import { ReleaseManifestInvalidError } from '../../src/server/errors.js';
import { RELEASE_NAME_PATTERN } from './release-names.js';

export const RELEASE_MANIFEST_FILE = 'release.json' as const;
export const RELEASE_MANIFEST_FORMAT_VERSION = 1 as const;

export const releaseManifestSchema = z
  .object({
    formatVersion: z.literal(RELEASE_MANIFEST_FORMAT_VERSION),
    releaseName: z.string().regex(RELEASE_NAME_PATTERN),
    builtAt: z.iso.datetime(),
    gitRevision: z.string().regex(/^[0-9a-f]{40}$/),
    siteOrigin: z.string(),
    /** readDataVersion() at decision time; a later ingest can only make the next check rebuild again. */
    dataVersion: z.number().int().nonnegative(),
    htmlPageCount: z.number().int().nonnegative(),
  })
  .strict();

export type ReleaseManifest = Readonly<z.output<typeof releaseManifestSchema>>;

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

/** Pure: parses manifest text; throws ReleaseManifestInvalidError naming the release and issue paths. */
export function parseReleaseManifest(releaseName: string, text: string): ReleaseManifest {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (cause) {
    throw new ReleaseManifestInvalidError(releaseName, [], cause);
  }
  const parsed = releaseManifestSchema.safeParse(json);
  if (!parsed.success) {
    throw new ReleaseManifestInvalidError(
      releaseName,
      parsed.error.issues.map((issue) => formatSchemaIssuePath(issue.path)),
    );
  }
  return parsed.data;
}

/** undefined when the release has no manifest (none yet); throws ReleaseManifestInvalidError when it is unparsable. */
export async function readReleaseManifest(
  releaseDirectory: string,
): Promise<ReleaseManifest | undefined> {
  let text: string;
  try {
    text = await readFile(join(releaseDirectory, RELEASE_MANIFEST_FILE), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) {
      return undefined;
    }
    throw error;
  }
  return parseReleaseManifest(basename(releaseDirectory), text);
}

/** Writes the manifest (validated first, so a bad one is never written). */
export async function writeReleaseManifest(
  releaseDirectory: string,
  manifest: ReleaseManifest,
): Promise<void> {
  const valid = releaseManifestSchema.parse(manifest);
  await writeFile(
    join(releaseDirectory, RELEASE_MANIFEST_FILE),
    `${JSON.stringify(valid, null, 2)}\n`,
    { encoding: 'utf8', flag: 'wx' },
  );
}
