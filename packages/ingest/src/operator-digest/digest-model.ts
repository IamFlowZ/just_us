/** The operator digest as data (M2-26 §3.1). Every free text in it is a {@link DigestText}. */
import type { Result } from '@just-us/shared';
import type { StatusClass } from '../page-views/page-view-key.js';
import type { QaCheckId, QaCheckStatus } from '../qa/qa-report.js';
import type { DigestText } from './digest-text.js';
import type { DigestWindow } from './digest-window.js';
import type { LookupAttemptGroup, LookupOutcomeWord } from './lookup-outcome-groups.js';

/** Why a section has no content. */
export const SECTION_UNAVAILABLE_REASONS = [
  /** The host command failed, so its file is absent. */
  'capture-missing',
  /** The file exists but does not parse. */
  'capture-malformed',
  'database-error',
  /** The release directory could not be read. */
  'site-unreadable',
] as const;
/** One of {@link SECTION_UNAVAILABLE_REASONS}. */
export type SectionUnavailableReason = (typeof SECTION_UNAVAILABLE_REASONS)[number];
/** A section, or why there is none. */
export type DigestSection<T> = Result<T, SectionUnavailableReason>;

/** Lookups in the week, our own checks already subtracted. */
export interface LookupSection {
  readonly attempted: number;
  readonly byGroup: Readonly<Record<LookupAttemptGroup, number>>;
  /** Non-zero outcomes of the attempt groups, largest first. */
  readonly outcomes: readonly { readonly outcome: LookupOutcomeWord; readonly count: number }[];
  /** Requests that were not a submitted address form. */
  readonly notAttempts: number;
  /** Outcome words this build does not know: a deploy changed the vocabulary. */
  readonly unrecognised: number;
  /** Our own smoke and probe requests, subtracted from the figures above. */
  readonly synthetic: number;
}

/** A text and how often it was counted. */
export interface CountedText {
  readonly text: DigestText;
  readonly count: number;
}

/** Page views of the week, or why there are none. */
export type PageViewSection =
  /** Nothing was ever folded. */
  | { readonly kind: 'no-data' }
  | {
      readonly kind: 'nothing-this-week';
      /** YYYY-MM-DD, or null when every stored day is later than the week. */
      readonly lastDay: string | null;
      readonly isSundayFolded: boolean;
    }
  | {
      readonly kind: 'views';
      /** Of 7. */
      readonly daysWithData: number;
      readonly isSundayFolded: boolean;
      /** Pages answered with 2xx (assets, robots.txt and the sitemap left out). */
      readonly successfulViews: number;
      /** Every request but assets. */
      readonly byStatusClass: readonly {
        readonly statusClass: StatusClass;
        readonly count: number;
      }[];
      /** At most 10. */
      readonly topPages: readonly CountedText[];
      readonly otherPageViews: number;
      /** At most 10. */
      readonly topReferrers: readonly CountedText[];
      /** Rejected, or below the cut. */
      readonly otherReferrerViews: number;
      readonly noReferrerViews: number;
    };

/** The week's runs of one ingest scope. */
export interface IngestScopeSummary {
  readonly scope: DigestText;
  readonly succeeded: number;
  readonly failed: number;
  readonly running: number;
  readonly inserted: number;
  readonly updated: number;
  readonly failedItems: number;
  /** ISO instant of the scope's last success, in the week or before it. */
  readonly lastSucceededAt: string | null;
}

/** Ingest runs started in the week. */
export interface IngestSection {
  readonly scopes: readonly IngestScopeSummary[];
  /** `access_log` runs: the nightly page-view fold. */
  readonly pageViewFolds: { readonly succeeded: number; readonly failed: number };
}

/** The QA checks, as of now. */
export interface QaSection {
  readonly checks: readonly {
    readonly id: QaCheckId;
    readonly status: QaCheckStatus;
    /** Only for warn and fail. */
    readonly detail: { readonly observed: DigestText; readonly expectation: DigestText } | null;
  }[];
}

/** Site releases of the week and the one being served. */
export interface ReleaseSection {
  readonly built: number;
  readonly failed: number;
  readonly current: {
    readonly name: DigestText;
    readonly builtAt: string;
    readonly htmlPageCount: number;
  } | null;
  /** A rollback pinned the release (HOLD). */
  readonly held: boolean;
}

/** The nightly dumps in S3. */
export interface DumpSection {
  readonly inWindow: number;
  readonly newest: { readonly at: string; readonly bytes: number } | null;
  readonly oldestInWindowBytes: number | null;
}

/** The box at collection time. */
export interface HostSection {
  readonly disk: { readonly totalBytes: number; readonly availableBytes: number };
  readonly memory: { readonly totalBytes: number; readonly availableBytes: number };
  readonly swap: { readonly totalBytes: number; readonly usedBytes: number };
}

/** Unit failures since the previous digest. */
export interface AlertSection {
  /** Grouped by unit, newest first. */
  readonly alerts: readonly {
    readonly subject: DigestText;
    /** Of the unit's newest alert. */
    readonly summary: DigestText;
    readonly count: number;
    readonly lastAt: string;
  }[];
  readonly failedUnitsNow: readonly DigestText[];
}

/** Everything one digest says. */
export interface OperatorDigest {
  readonly window: DigestWindow;
  readonly lookups: DigestSection<LookupSection>;
  readonly pageViews: DigestSection<PageViewSection>;
  readonly ingest: DigestSection<IngestSection>;
  readonly qa: DigestSection<QaSection>;
  readonly releases: DigestSection<ReleaseSection>;
  readonly dumps: DigestSection<DumpSection>;
  readonly host: DigestSection<HostSection>;
  readonly alerts: DigestSection<AlertSection>;
}

/** The digest's sections, in the order they are printed. */
export const DIGEST_SECTION_NAMES = [
  'lookups',
  'pageViews',
  'ingest',
  'qa',
  'releases',
  'dumps',
  'host',
  'alerts',
] as const satisfies readonly (keyof OperatorDigest)[];
/** One of {@link DIGEST_SECTION_NAMES}. */
export type DigestSectionName = (typeof DIGEST_SECTION_NAMES)[number];

/** Pure. The sections that could not be read. */
export function unavailableSections(digest: OperatorDigest): readonly DigestSectionName[] {
  return DIGEST_SECTION_NAMES.filter((name) => !digest[name].ok);
}
