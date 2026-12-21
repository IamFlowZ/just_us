/**
 * M2-17: the counts, change lines and stderr text of `ingest indiana-term-history`. Pure. A dry run
 * and a real run print the same change lines; only the write counts and the last line differ.
 */
import type { Chamber, IngestRunCounts, TermDateSource } from '@just-us/db';
import type { IndianaPeopleDirectory } from '../client/people-repo-dtos.js';
import type {
  PersonPlanConflict,
  PersonTermPlan,
  PlannedTerm,
  TermEndOutcome,
  TermStartOutcome,
} from '../map/plan-term-history.js';

/** Why a listed file or a legislator counts as failed. */
export const TERM_HISTORY_FAILURE_KINDS = [
  'unrecognised-file-name',
  'duplicate-person-file',
  'yaml-invalid',
  'schema-invalid',
  'source-id-mismatch',
  'person-conflict',
] as const;
/** One of {@link TERM_HISTORY_FAILURE_KINDS}. */
export type TermHistoryFailureKind = (typeof TERM_HISTORY_FAILURE_KINDS)[number];

/** `ingest_runs.counts` of an `indiana:term-history` run. */
export interface IndianaTermHistoryRunCounts extends IngestRunCounts {
  /** Person files fetched. */
  readonly fetched: number;
  /** Published rows inserted (re-dates). */
  readonly inserted: number;
  /** Same-key rows whose sources or end changed. */
  readonly updated: number;
  /** Terms needing no write. */
  readonly unchanged: number;
  /** Re-dates that restored an earlier removed row. */
  readonly restored: number;
  /** Derived rows marked removed. */
  readonly removed: number;
  /** Listed files of people we do not hold (retired members never synced). */
  readonly skipped: number;
  /** = sum of failedByKind. */
  readonly failed: number;
  readonly failedByKind?: Readonly<Partial<Record<TermHistoryFailureKind, number>>>;
  readonly filesListed: number;
  readonly startsConfirmed: number;
  readonly startsRedated: number;
  readonly startsUnpublished: number;
  readonly endsPublished: number;
  readonly endsLaterThanObserved: number;
  readonly termsWithoutPublishedRole: number;
  readonly termsAmbiguous: number;
  /** File found, no live term (andy-zay): nothing inserted. */
  readonly legislatorsWithoutTerms: number;
  /** Held by us, no file at the commit. */
  readonly legislatorsMissingFromSource: number;
  /** The pinned openstates/people commit. */
  readonly sourceCommit: string;
}

/** One printable change (dry run and real run print the same lines). */
export interface TermHistoryChangeLine {
  readonly slug: string;
  readonly chamber: Chamber;
  readonly districtCode: string;
  readonly write: PlannedTerm['write'];
  readonly startOutcome: TermStartOutcome;
  readonly endOutcome: TermEndOutcome;
  readonly storedStartOn: string;
  readonly nextStartOn: string;
  /** Who set the start after the backfill. */
  readonly nextStartSource: TermDateSource;
  readonly storedEndOn: string | null;
  readonly nextEndOn: string | null;
  readonly refusedEndOn: string | null;
}

/** One legislator nothing was written for. */
export interface TermHistoryConflictLine {
  readonly slug: string;
  readonly conflict: PersonPlanConflict;
  readonly detail: string;
}

/** What the command did. */
export interface IndianaTermHistoryReport {
  readonly dryRun: boolean;
  readonly commit: string;
  /** Null on a dry run. */
  readonly runId: string | null;
  readonly counts: IndianaTermHistoryRunCounts;
  /** Listed files per directory (the header line). */
  readonly filesListedByDirectory: Readonly<Record<IndianaPeopleDirectory, number>>;
  /** Every term except 'confirmed' with write 'none' and 'open' (the quiet majority on a re-run). */
  readonly changes: readonly TermHistoryChangeLine[];
  readonly conflicts: readonly TermHistoryConflictLine[];
  /** Slugs of the legislators with a file but no live term, sorted. */
  readonly legislatorsWithoutTerms: readonly string[];
}

/** The plan-derived counts of a run (everything but the listing, fetch and write counts). */
export type PlannedTermCounts = Pick<
  IndianaTermHistoryRunCounts,
  | 'unchanged'
  | 'startsConfirmed'
  | 'startsRedated'
  | 'startsUnpublished'
  | 'endsPublished'
  | 'endsLaterThanObserved'
  | 'termsWithoutPublishedRole'
  | 'termsAmbiguous'
>;

function plannedTermsOf(plans: readonly PersonTermPlan[]): readonly PlannedTerm[] {
  return plans.flatMap((plan) => (plan.kind === 'planned' ? plan.terms : []));
}

/** Pure: the outcome counts over every planned (non-conflict) legislator's terms. */
export function countPlannedTerms(plans: readonly PersonTermPlan[]): PlannedTermCounts {
  const planned = plannedTermsOf(plans);
  const count = (predicate: (term: PlannedTerm) => boolean): number =>
    planned.filter(predicate).length;
  return {
    unchanged: count((term) => term.write === 'none'),
    startsConfirmed: count((term) => term.startOutcome === 'confirmed'),
    startsRedated: count((term) => term.startOutcome === 'redated'),
    startsUnpublished: count((term) => term.startOutcome === 'unpublished'),
    endsPublished: count((term) => term.endOutcome === 'published'),
    endsLaterThanObserved: count((term) => term.endOutcome === 'later-than-observed'),
    termsWithoutPublishedRole: count((term) => term.startOutcome === 'no-published-role'),
    termsAmbiguous: count((term) => term.startOutcome === 'ambiguous-role'),
  };
}

function isQuiet(term: PlannedTerm): boolean {
  return term.startOutcome === 'confirmed' && term.write === 'none' && term.endOutcome === 'open';
}

/** Pure: the change lines of the planned legislators, in plan order (slug order from the reader). */
export function changeLinesOf(plans: readonly PersonTermPlan[]): readonly TermHistoryChangeLine[] {
  return plans.flatMap((plan) =>
    plan.kind === 'planned'
      ? plan.terms
          .filter((term) => !isQuiet(term))
          .map((term) => ({
            slug: plan.subject.slug,
            chamber: term.stored.chamber,
            districtCode: term.stored.districtCode,
            write: term.write,
            startOutcome: term.startOutcome,
            endOutcome: term.endOutcome,
            storedStartOn: term.stored.startOn,
            nextStartOn: term.next.startOn,
            nextStartSource: term.next.startSource,
            storedEndOn: term.stored.endOn,
            nextEndOn: term.next.endOn,
            refusedEndOn: term.refusedEndOn,
          }))
      : [],
  );
}

/** Pure: the conflict lines, in plan order. */
export function conflictLinesOf(
  plans: readonly PersonTermPlan[],
): readonly TermHistoryConflictLine[] {
  return plans.flatMap((plan) =>
    plan.kind === 'conflict'
      ? [{ slug: plan.subject.slug, conflict: plan.conflict, detail: plan.detail }]
      : [],
  );
}

const WRITE_LABELS = {
  redate: 're-date',
  update: 'update',
  none: 'keep',
} as const satisfies Readonly<Record<PlannedTerm['write'], string>>;
const SHORT_COMMIT_LENGTH = 8;
const CHAMBER_COLUMN_WIDTH = 'senate'.length;
const DISTRICT_COLUMN_WIDTH = 'IN-HD-100'.length;
const WRITE_COLUMN_WIDTH = 're-date'.length;
const SUMMARY_CONTINUATION_INDENT = ' '.repeat('summary: '.length);

function describeStart(line: TermHistoryChangeLine): string {
  switch (line.startOutcome) {
    case 'redated':
      return `start ${line.storedStartOn} → ${line.nextStartOn} (published)`;
    case 'confirmed':
      return `start ${line.nextStartOn} confirmed (published)`;
    case 'unpublished':
      return `start ${line.storedStartOn} ${line.nextStartSource} (role has no start_date)`;
    case 'no-published-role':
      return `start ${line.storedStartOn} ${line.nextStartSource} (no published role)`;
    case 'ambiguous-role':
      return `start ${line.storedStartOn} ${line.nextStartSource} (several published roles match)`;
  }
}

function describeEnd(line: TermHistoryChangeLine): string | null {
  switch (line.endOutcome) {
    case 'open':
    case 'no-published-role':
    case 'ambiguous-role':
      return null;
    case 'published':
      return line.storedEndOn === line.nextEndOn
        ? `end ${line.nextEndOn ?? 'open'} confirmed (published)`
        : `end ${line.storedEndOn ?? 'open'} → ${line.nextEndOn ?? 'open'} (published)`;
    case 'later-than-observed':
      return `end ${line.storedEndOn ?? 'open'} kept (published ${line.refusedEndOn ?? '?'} is later than observed)`;
    case 'unpublished':
      return `end ${line.storedEndOn ?? 'open'} kept (role has no end_date)`;
  }
}

/** Pure: one change as a stderr line (without the trailing newline). */
export function formatTermHistoryChangeLine(
  line: TermHistoryChangeLine,
  slugWidth: number,
): string {
  const end = describeEnd(line);
  return [
    '  ',
    WRITE_LABELS[line.write].padEnd(WRITE_COLUMN_WIDTH),
    '  ',
    line.chamber.padEnd(CHAMBER_COLUMN_WIDTH),
    '  ',
    line.districtCode.padEnd(DISTRICT_COLUMN_WIDTH),
    '  ',
    line.slug.padEnd(slugWidth),
    '  ',
    describeStart(line),
    end === null ? '' : `; ${end}`,
  ].join('');
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Pure: report → stderr lines (header, one line per change/conflict, summary, '(dry run: nothing written)'). */
export function formatTermHistoryReport(report: IndianaTermHistoryReport): readonly string[] {
  const { counts } = report;
  const failed = counts.failed > 0 ? `, ${counts.failed} failed` : '';
  const header = `indiana-term-history: openstates/people@${report.commit.slice(0, SHORT_COMMIT_LENGTH)} — ${counts.filesListed} files listed (${report.filesListedByDirectory['data/in/legislature']} legislature, ${report.filesListedByDirectory['data/in/retired']} retired), ${counts.fetched} fetched, ${counts.skipped} skipped${failed}`;
  const slugWidth = Math.max(0, ...report.changes.map((line) => line.slug.length));
  const withoutTerms =
    report.legislatorsWithoutTerms.length === 0
      ? ''
      : ` (${report.legislatorsWithoutTerms.join(', ')})`;
  const missing =
    counts.legislatorsMissingFromSource > 0
      ? `; ${plural(counts.legislatorsMissingFromSource, 'legislator')} missing from the source`
      : '';
  const lines = [
    header,
    ...report.changes.map((line) => formatTermHistoryChangeLine(line, slugWidth)),
    ...report.conflicts.map(
      (line) => `  conflict  ${line.slug}: ${line.conflict}: ${line.detail} (nothing written)`,
    ),
    `summary: ${counts.startsRedated} re-dated, ${counts.startsConfirmed} confirmed, ${plural(counts.startsUnpublished, 'unpublished start')}, ${counts.termsWithoutPublishedRole} without a published role, ${counts.termsAmbiguous} ambiguous, ${plural(report.conflicts.length, 'conflict')};`,
    `${SUMMARY_CONTINUATION_INDENT}ends: ${counts.endsPublished} published, ${counts.endsLaterThanObserved} later than observed (kept derived); ${plural(counts.legislatorsWithoutTerms, 'legislator')} without terms${withoutTerms}${missing}`,
  ];
  return report.dryRun
    ? [...lines, '(dry run: nothing written)']
    : [
        ...lines,
        `writes: ${counts.inserted} inserted, ${counts.restored} restored, ${counts.updated} updated, ${counts.removed} removed, ${counts.unchanged} unchanged`,
      ];
}
