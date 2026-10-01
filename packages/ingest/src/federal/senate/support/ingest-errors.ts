// TODO(M1-08): consolidate with common/ (M1-04's `errors.ts`). Codes and class names match M1-04's
// design so the merge is a move, not a rename.
import { JustUsError } from '@just-us/shared';
import { congressSessionName } from './calendar.js';

/** Stable codes of the errors the Senate step throws (M1-04's registry names). */
export const SENATE_INGEST_ERROR_CODES = {
  INGEST_NO_TRACKED_MEMBERS: 'INGEST_NO_TRACKED_MEMBERS',
  INGEST_SOURCE_DATA: 'INGEST_SOURCE_DATA',
  INGEST_SOURCE_UNAVAILABLE: 'INGEST_SOURCE_UNAVAILABLE',
} as const;

/** Sources whose payloads the Senate step validates. */
export const SENATE_DATA_SOURCES = ['senate.gov', 'congress-legislators'] as const;
/** One of {@link SENATE_DATA_SOURCES}. */
export type SenateDataSource = (typeof SENATE_DATA_SOURCES)[number];

/** Documents the Senate step validates. */
export const SENATE_DATA_ENTITIES = [
  'senate-vote',
  'senate-vote-menu',
  'cvc-member-data',
  'current-legislators',
] as const;
/** One of {@link SENATE_DATA_ENTITIES}. */
export type SenateDataEntity = (typeof SENATE_DATA_ENTITIES)[number];

/**
 * A payload that passed its zod schema but breaks an invariant the pipeline relies on (see
 * `SENATE_XML_INVARIANTS`). Message: "senate.gov senate-vote 119-2-00244: tally-mismatch: …".
 */
export class SourceDataError extends JustUsError<
  typeof SENATE_INGEST_ERROR_CODES.INGEST_SOURCE_DATA
> {
  readonly source: SenateDataSource;
  readonly entity: SenateDataEntity;
  /** '119-2-00244', 'menu 119-2'. */
  readonly key: string;
  /** The violated invariant, e.g. 'tally-mismatch'. */
  readonly invariant: string;

  constructor(input: {
    readonly source: SenateDataSource;
    readonly entity: SenateDataEntity;
    readonly key: string;
    readonly invariant: string;
    readonly detail: string;
    readonly context?: Readonly<Record<string, unknown>>;
  }) {
    super({
      code: SENATE_INGEST_ERROR_CODES.INGEST_SOURCE_DATA,
      message: `${input.source} ${input.entity} ${input.key}: ${input.invariant}: ${input.detail}`,
      context: {
        source: input.source,
        entity: input.entity,
        key: input.key,
        invariant: input.invariant,
        ...input.context,
      },
    });
    this.source = input.source;
    this.entity = input.entity;
    this.key = input.key;
    this.invariant = input.invariant;
  }
}

/** No legislator has a 'lis' identifier, so no Senate position could resolve (§4.2 step 3). */
export class NoTrackedMembersError extends JustUsError<
  typeof SENATE_INGEST_ERROR_CODES.INGEST_NO_TRACKED_MEMBERS
> {
  readonly congress: number;

  constructor(congress: number) {
    super({
      code: SENATE_INGEST_ERROR_CODES.INGEST_NO_TRACKED_MEMBERS,
      message: `No legislator has an LIS identifier, so Senate votes of the ${congressSessionName(congress)} cannot resolve Indiana's senators: run \`just ingest federal --only members\` first`,
      context: { congress },
    });
    this.congress = congress;
  }
}

/** The breaker: this many consecutive transport failures in one step mean the host is down. */
export class SourceUnavailableError extends JustUsError<
  typeof SENATE_INGEST_ERROR_CODES.INGEST_SOURCE_UNAVAILABLE
> {
  readonly consecutiveFailures: number;
  readonly lastItemKey: string;

  constructor(input: {
    readonly consecutiveFailures: number;
    readonly lastItemKey: string;
    readonly cause: unknown;
  }) {
    super({
      code: SENATE_INGEST_ERROR_CODES.INGEST_SOURCE_UNAVAILABLE,
      message: `${input.consecutiveFailures} consecutive items failed with transport errors (last: ${input.lastItemKey}); stopping this step`,
      cause: input.cause,
      context: { consecutiveFailures: input.consecutiveFailures, lastItemKey: input.lastItemKey },
    });
    this.consecutiveFailures = input.consecutiveFailures;
    this.lastItemKey = input.lastItemKey;
  }
}
