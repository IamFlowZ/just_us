/** RELEASES: builds and failures of the week, and the release being served (M2-26 §4.4). */
import { err, ok } from '@just-us/shared';
import { z } from 'zod';
import type { DigestSection, ReleaseSection } from '../digest-model.js';
import { toReleaseName } from '../digest-text.js';
import { type DigestWindow, isInWindow } from '../digest-window.js';
import type { JournalRecord } from '../journal-lines.js';

/** `msg` of packages/web/scripts/release-site.ts after a build or a skip. */
export const RELEASE_FINISHED_MESSAGE = 'site release finished';
/** Its `msg` after a failure. */
export const RELEASE_FAILED_MESSAGE = 'site release failed';

const finishedLineSchema = z.object({
  msg: z.literal(RELEASE_FINISHED_MESSAGE),
  decision: z.literal('build'),
  releaseName: z.string(),
});
const failedLineSchema = z.object({ msg: z.literal(RELEASE_FAILED_MESSAGE) });
/** The fields of release.json the digest prints. */
const manifestSchema = z.object({
  releaseName: z.string(),
  builtAt: z.iso.datetime(),
  htmlPageCount: z.number().int().nonnegative(),
});

/** What the release directory says. */
export interface ReleaseDirectoryState {
  readonly manifests: readonly unknown[];
  readonly currentReleaseName: string | null;
  readonly held: boolean;
}

/**
 * Pure. Builds come from the unit's journal plus the kept manifests, without duplicates: a deploy's
 * forced release runs outside the unit, so only its manifest shows it. Five releases are kept, so more
 * than five deploys in a week can undercount.
 */
export function summarizeReleases(
  records: readonly JournalRecord[],
  site: ReleaseDirectoryState,
  window: DigestWindow,
): DigestSection<ReleaseSection> {
  const manifests = z.array(manifestSchema).safeParse(site.manifests);
  if (!manifests.success) {
    return err('site-unreadable');
  }
  const inWindow = records.filter(({ at }) => isInWindow(at, window));
  const built = new Set([
    ...inWindow.flatMap(({ record }) => {
      const line = finishedLineSchema.safeParse(record);
      return line.success ? [line.data.releaseName] : [];
    }),
    ...manifests.data
      .filter(({ builtAt }) => isInWindow(new Date(builtAt), window))
      .map(({ releaseName }) => releaseName),
  ]);
  const current = manifests.data.find(({ releaseName }) => releaseName === site.currentReleaseName);
  const currentName = current === undefined ? null : toReleaseName(current.releaseName);
  return ok({
    built: built.size,
    failed: inWindow.filter(({ record }) => failedLineSchema.safeParse(record).success).length,
    current:
      current === undefined || currentName === null
        ? null
        : { name: currentName, builtAt: current.builtAt, htmlPageCount: current.htmlPageCount },
    held: site.held,
  });
}
