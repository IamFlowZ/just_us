/**
 * The adapter-neutral shape of one Open States bill (design §3.4). The API adapter and the bulk
 * CSV adapter both produce exactly this, and the bill mapper reads nothing else. Fields that exist
 * in only one source are nullable. Everything the mapper derives (latest action, introduced date,
 * chamber, keys) it derives from these fields, so an API run and a bulk run of the same bill
 * produce the same rows apart from `raw`, `source_updated_at` and `detail_fetched_at`.
 */

/** Which adapter produced a record; stored with the payload in `raw`. */
export const RAW_ADAPTERS = ['openstates-api-v3', 'openstates-bulk-csv-2'] as const;
/** One of {@link RAW_ADAPTERS}. */
export type RawAdapter = (typeof RAW_ADAPTERS)[number];

/** What lands in `bills.raw` / `votes.raw`: the source record as received, tagged with its adapter. */
export interface OpenStatesRawEnvelope {
  readonly adapter: RawAdapter;
  /** API: the bill object minus `votes` (each vote's raw holds the vote); bulk: the joined CSV rows. */
  readonly payload: unknown;
}

/** A link with its note (`sources[]`). */
export interface OpenStatesLinkRecord {
  readonly url: string;
  readonly note: string;
}

/** One sponsorship as Open States records it. */
export interface OpenStatesSponsorshipRecord {
  /** 'Greg Walker' (IGA first + last name). */
  readonly name: string;
  /** 'author' | 'coauthor' | 'sponsor' | 'cosponsor' expected. */
  readonly classification: string;
  readonly primary: boolean;
  /** 'person'. */
  readonly entityType: string;
  /** Resolved by Open States, or null. */
  readonly personId: string | null;
}

/** One action of a bill. */
export interface OpenStatesActionRecord {
  readonly order: number;
  /** 'YYYY-MM-DD' (Indiana actions are date-only). */
  readonly date: string;
  readonly description: string;
  readonly classification: readonly string[];
  /** 'lower' | 'upper' | 'executive'; null when a bulk organization id is unknown. */
  readonly organizationClassification: string | null;
  readonly raw: unknown;
}

/** One version (print) of a bill. */
export interface OpenStatesVersionRecord {
  /** 'Introduced House Bill (H)'. */
  readonly note: string;
  /** '' for Indiana. */
  readonly date: string;
  readonly links: readonly { readonly url: string; readonly mediaType: string }[];
}

/** One count of a vote event. */
export interface OpenStatesVoteCountRecord {
  readonly option: string;
  readonly value: number;
}

/** One voter's position in a vote event. */
export interface OpenStatesVotePositionRecord {
  readonly option: string;
  /** As printed on the roll call: 'Walker G', 'Jackson, L', 'Mr. Speaker'. */
  readonly voterName: string;
  /** Resolved by Open States, or null. */
  readonly voterPersonId: string | null;
}

/** One element of Open States `abstracts[]` (API) or one `bill_abstracts.csv` row (bulk). */
export interface OpenStatesAbstractRecord {
  /** As received; may be the literal 'None' (the upstream scraper writes Python None as text). */
  readonly abstract: string;
  /** 'Digest' for Indiana; '' when absent. */
  readonly note: string;
}

/** One vote event of a bill. */
export interface OpenStatesVoteRecord {
  /** 'ocd-vote/…'; regenerates upstream, so it is kept in raw only. */
  readonly openstatesVoteId: string | null;
  readonly motionText: string;
  readonly motionClassification: readonly string[];
  /** '2026-02-24T11:35:46-05:00'. */
  readonly startDate: string;
  /** 'pass' | 'fail'. */
  readonly result: string;
  /** 'lower' | 'upper'. */
  readonly organizationClassification: string;
  readonly counts: readonly OpenStatesVoteCountRecord[];
  readonly positions: readonly OpenStatesVotePositionRecord[];
  /** `[0].url` is the roll-call PDF. */
  readonly sources: readonly OpenStatesLinkRecord[];
  readonly raw: OpenStatesRawEnvelope;
}

/** One bill with everything under it, from either adapter. */
export interface OpenStatesBillRecord {
  /** 'ocd-bill/…' → `bills.source_id`. */
  readonly openstatesBillId: string;
  /** '2026'. */
  readonly sessionIdentifier: string;
  /** 'HB 1001'. */
  readonly identifier: string;
  readonly title: string;
  /** ['bill']. */
  readonly classification: readonly string[];
  readonly subjects: readonly string[];
  /** 'lower' | 'upper' expected. */
  readonly originOrganizationClassification: string;
  /** ISO instant: the API's `updated_at`; bulk: the export's Generated At (an upper bound). */
  readonly updatedAt: string | null;
  /** API only. */
  readonly openstatesUrl: string | null;
  /** The IGA bill page and the IGA API link. */
  readonly sources: readonly OpenStatesLinkRecord[];
  readonly sponsorships: readonly OpenStatesSponsorshipRecord[];
  readonly actions: readonly OpenStatesActionRecord[];
  readonly versions: readonly OpenStatesVersionRecord[];
  /**
   * null = the source did not provide abstracts (a bulk archive without bill_abstracts.csv): stored
   * digests stay untouched. [] = provided, and the bill has none.
   */
  readonly abstracts: readonly OpenStatesAbstractRecord[] | null;
  /** null = the source did not provide the bill's vote set; existing votes are then left untouched. */
  readonly votes: readonly OpenStatesVoteRecord[] | null;
  /** ISO instant: the API page's fetch time; bulk: Generated At → `bills.detail_fetched_at`. */
  readonly fetchedAt: string;
  readonly raw: OpenStatesRawEnvelope;
}
