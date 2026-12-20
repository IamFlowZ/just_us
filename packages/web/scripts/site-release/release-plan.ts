/**
 * Whether the site needs a new release (M2-10 §3.3). Pure: the release CLI gathers the inputs.
 */
import { DISPLAY_TIME_ZONE } from '../../src/server/data-freshness.js';
import type { ReleaseManifest } from './release-manifest.js';

export const REBUILD_REASONS = [
  'forced',
  'no-current-release',
  'data-changed',
  'code-changed',
  'origin-changed',
  'daily-refresh',
] as const;
export type RebuildReason = (typeof REBUILD_REASONS)[number];

export const SKIP_REASONS = ['held', 'unchanged'] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

export type RebuildDecision =
  | { readonly kind: 'build'; readonly reason: RebuildReason }
  | { readonly kind: 'skip'; readonly reason: SkipReason };

export interface RebuildInputs {
  readonly current: ReleaseManifest | undefined;
  /** HOLD file present (after a rollback). */
  readonly held: boolean;
  /** --force (deploy); overrides `held`. */
  readonly force: boolean;
  readonly dataVersion: number;
  /** JUST_US_GIT_REVISION baked into the jobs image. */
  readonly gitRevision: string;
  readonly siteOrigin: string;
  readonly now: Date;
}

const DISPLAY_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: DISPLAY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Pure: 'YYYY-MM-DD' of an instant in Indiana time (en-CA formats dates that way). */
export function displayDayOf(instant: Date): string {
  return DISPLAY_DAY_FORMAT.format(instant);
}

/**
 * Precedence: force → build; held → skip; no current → build; revision, origin, data version
 * (greater) → build; the current release's builtAt falls on an earlier day in
 * America/Indiana/Indianapolis (DISPLAY_TIME_ZONE) than `now` → 'daily-refresh' (keeps "Data last
 * updated" at most a day stale); otherwise skip 'unchanged'.
 */
export function decideRebuild(inputs: RebuildInputs): RebuildDecision {
  if (inputs.force) {
    return { kind: 'build', reason: 'forced' };
  }
  if (inputs.held) {
    return { kind: 'skip', reason: 'held' };
  }
  const { current } = inputs;
  if (current === undefined) {
    return { kind: 'build', reason: 'no-current-release' };
  }
  if (current.gitRevision !== inputs.gitRevision) {
    return { kind: 'build', reason: 'code-changed' };
  }
  if (current.siteOrigin !== inputs.siteOrigin) {
    return { kind: 'build', reason: 'origin-changed' };
  }
  if (inputs.dataVersion > current.dataVersion) {
    return { kind: 'build', reason: 'data-changed' };
  }
  if (displayDayOf(new Date(current.builtAt)) < displayDayOf(inputs.now)) {
    return { kind: 'build', reason: 'daily-refresh' };
  }
  return { kind: 'skip', reason: 'unchanged' };
}
