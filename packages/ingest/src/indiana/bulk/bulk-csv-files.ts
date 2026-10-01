/**
 * What the Open States bulk exporter (`bulk_export.py`, CSV format 2.x) writes, and what the Indiana
 * ingest requires of it (design §3.5, F3). The exporter writes one CSV per table and writes no file
 * at all for an empty table, so each file has a presence rule. Only the columns listed are read;
 * extra columns are ignored.
 */

/** README `CSV Format Version: 2.1` → major version 2. */
export const BULK_CSV_FORMAT_MAJOR_VERSION = '2';

/**
 * - `always`: absence is a format error (a session with bills always has these).
 * - `optional`: absence means an empty table (abstracts) or "votes not provided" (votes: existing
 *   votes are left untouched).
 * - `with-votes`: required whenever `votes.csv` is present.
 */
export const BULK_CSV_PRESENCE_RULES = ['always', 'optional', 'with-votes'] as const;
/** One of {@link BULK_CSV_PRESENCE_RULES}. */
export type BulkCsvPresenceRule = (typeof BULK_CSV_PRESENCE_RULES)[number];

/** The exporter's tables that the Indiana ingest reads. */
export const BULK_CSV_FILES = {
  bills: {
    suffix: 'bills',
    presence: 'always',
    columns: [
      'id',
      'identifier',
      'title',
      'classification',
      'subject',
      'session_identifier',
      'organization_classification',
    ],
  },
  billAbstracts: {
    suffix: 'bill_abstracts',
    presence: 'optional',
    columns: ['bill_id', 'abstract', 'note'],
  },
  billActions: {
    suffix: 'bill_actions',
    presence: 'always',
    columns: ['bill_id', 'organization_id', 'description', 'date', 'classification', 'order'],
  },
  billSources: {
    suffix: 'bill_sources',
    presence: 'always',
    columns: ['bill_id', 'url', 'note'],
  },
  billSponsorships: {
    suffix: 'bill_sponsorships',
    presence: 'always',
    columns: ['bill_id', 'name', 'entity_type', 'person_id', 'primary', 'classification'],
  },
  billVersions: {
    suffix: 'bill_versions',
    presence: 'always',
    columns: ['id', 'bill_id', 'note', 'date'],
  },
  billVersionLinks: {
    suffix: 'bill_version_links',
    presence: 'always',
    columns: ['version_id', 'media_type', 'url'],
  },
  votes: {
    suffix: 'votes',
    presence: 'optional',
    columns: [
      'id',
      'motion_text',
      'motion_classification',
      'start_date',
      'result',
      'organization_id',
      'bill_id',
      'session_identifier',
    ],
  },
  votePeople: {
    suffix: 'vote_people',
    presence: 'with-votes',
    columns: ['vote_event_id', 'option', 'voter_name', 'voter_id'],
  },
  voteCounts: {
    suffix: 'vote_counts',
    presence: 'with-votes',
    columns: ['vote_event_id', 'option', 'value'],
  },
  voteSources: {
    suffix: 'vote_sources',
    presence: 'with-votes',
    columns: ['vote_event_id', 'url', 'note'],
  },
  organizations: {
    suffix: 'organizations',
    presence: 'always',
    columns: ['id', 'classification'],
  },
} as const satisfies Readonly<
  Record<
    string,
    {
      readonly suffix: string;
      readonly presence: BulkCsvPresenceRule;
      readonly columns: readonly string[];
    }
  >
>;

/** A key of {@link BULK_CSV_FILES}, e.g. `votePeople`. */
export type BulkCsvFileKey = keyof typeof BULK_CSV_FILES;

/** The keys of {@link BULK_CSV_FILES} in declaration order. */
export const BULK_CSV_FILE_KEYS = Object.keys(BULK_CSV_FILES) as readonly BulkCsvFileKey[];

/**
 * Entry path inside the zip: `IN/2026/IN_2026_vote_people.csv`. The state is used as given: the
 * exporter writes the upper-case abbreviation (verified on the 2026 archive), so readers pass the
 * README's value and fall back to other cases.
 */
export function bulkCsvEntryPath(state: string, session: string, suffix: string): string {
  return `${state}/${session}/${state}_${session}_${suffix}.csv`;
}
