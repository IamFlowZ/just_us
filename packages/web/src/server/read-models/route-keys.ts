/**
 * The natural keys pages are routed and selected by. Data only: `site-routes.ts` turns them into
 * URLs.
 */
import type { Chamber, GovernmentLevel, SourceSystem } from '@just-us/db';

/** The natural key of a bill page (M2-07 §3.1). Unique in practice; site-routes asserts it per build. */
export interface BillRouteKey {
  readonly level: GovernmentLevel;
  /** legislative_sessions.identifier: '119' | '2026' */
  readonly sessionIdentifier: string;
  /** bills.bill_type: 'hr' | 'hb' | 'sjr' */
  readonly billType: string;
  /** bills.number */
  readonly number: number;
}

/**
 * The natural key of a roll-call page (M2-08 §3.1). Read from columns; `sourceId` is parsed only for
 * Indiana's hash fallback.
 */
export interface VoteRouteKey {
  readonly level: GovernmentLevel;
  readonly chamber: Chamber;
  readonly sessionIdentifier: string;
  /** Federal 1 | 2; Indiana null. */
  readonly congressSession: number | null;
  /** Null only for an Indiana hash-key vote (none today). */
  readonly rollCallNumber: number | null;
  readonly sourceId: string;
}

/** The stored natural id of a vote (votes_source_source_id_unique). Selects pages; never appears in a URL. */
export interface VoteSourceKey {
  readonly source: SourceSystem;
  readonly sourceId: string;
}

/** A bill as other pages mention it. */
export interface BillReference {
  readonly routeKey: BillRouteKey;
  /** bills.slug, kept for fixture names and selection. */
  readonly slug: string;
  /** 'H.R. 1' | 'HB 1001' */
  readonly identifier: string;
  readonly title: string;
}
