/**
 * DIGESTS (M2-11 §3.5, §7.1): per Indiana session, how many bills carry a current LSA digest on
 * their latest live version, judged against what the stored source payload (`bills.raw`) says; and
 * the provenance of every stored summary. A digest in the payload follows the mapper's rules
 * (design §4.1): an abstract noted `Digest` whose whitespace-collapsed text is neither '' nor
 * `None`, whitespace collapsed over the mapper's own set (DIGEST_WHITESPACE_CLASS). Both
 * adapters store `abstract` and `note` keys (API objects, bulk CSV rows).
 */
import type { DatabaseExecutor } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { DIGEST_WHITESPACE_CLASS } from '../../indiana/map/map-digest.js';
import type { QaDigestCoverage, QaSummaryProvenance } from '../qa-report.js';
import { countSchema, selectRows } from './sql-rows.js';

/** Examples listed per anomaly. */
const DIGEST_EXAMPLE_LIMIT = 25;
/** The title of Indiana's placeholder bills, which carry no digest by design. */
export const VEHICLE_BILL_TITLE = 'Vehicle Bill.';

const identifierListSchema = z.array(z.string()).nullable();

const digestCoverageRowSchema = z.object({
  session: z.string(),
  eligible_bills: countSchema,
  eligible_with_current_digest: countSchema,
  eligible_without_source_digest: countSchema,
  vehicle_bills_without_source_digest: countSchema,
  resolutions: countSchema,
  resolutions_with_current_digest: countSchema,
  source_digest_not_current: countSchema,
  source_digest_deferred: countSchema,
  multiple_current_digests: countSchema,
  source_digest_not_current_examples: identifierListSchema,
  source_digest_deferred_examples: identifierListSchema,
  multiple_current_digests_examples: identifierListSchema,
  non_vehicle_without_source_digest_examples: identifierListSchema,
});

/**
 * One row per Indiana session with bills. Bills, versions and summaries are read as stored: a
 * current lsa row on a removed version does not count as current (readers hide it), and two
 * current rows on one bill are counted wherever they sit (removed versions included, on purpose).
 */
export async function readIndianaDigestCoverage(
  executor: DatabaseExecutor,
): Promise<readonly QaDigestCoverage[]> {
  const rows = await selectRows(
    executor,
    sql`with bill_facts as (
          select b.id, s.identifier as session, b.bill_type, b.number, b.identifier,
                 b.bill_type in ('hb', 'sb', 'hjr', 'sjr') as eligible,
                 btrim(b.title) = ${VEHICLE_BILL_TITLE} as vehicle,
                 exists (
                   select 1
                     from jsonb_array_elements(
                            case when jsonb_typeof(b.raw -> 'payload' -> 'abstracts') = 'array'
                                 then b.raw -> 'payload' -> 'abstracts' else '[]'::jsonb end) a
                    where lower(btrim(coalesce(a ->> 'note', ''))) = 'digest'
                      and btrim(regexp_replace(coalesce(a ->> 'abstract', ''), ${sql.raw(`'${DIGEST_WHITESPACE_CLASS}+'`)}, ' ', 'g'))
                          not in ('', 'None')
                 ) as has_source_digest,
                 -- the reconciler's latestVersionKey === null: no live version means a deferred digest (M2-13)
                 exists (select 1 from bill_versions bv
                          where bv.bill_id = b.id and bv.removed_at is null) as has_live_version,
                 (select count(*) from summaries su
                    join bill_versions bv on bv.id = su.bill_version_id
                   where bv.bill_id = b.id and su.generator = 'lsa' and su.is_current) as current_rows,
                 exists (
                   select 1 from summaries su
                     join bill_versions bv on bv.id = su.bill_version_id
                    where bv.bill_id = b.id and su.generator = 'lsa' and su.is_current
                      and bv.removed_at is null
                      and bv.sequence = (select max(latest.sequence) from bill_versions latest
                                          where latest.bill_id = b.id and latest.removed_at is null)
                 ) as current_on_latest
            from bills b
            join legislative_sessions s on s.id = b.session_id
           where b.source = 'openstates'
        )
        select session,
               (count(*) filter (where eligible))::int as eligible_bills,
               (count(*) filter (where eligible and current_on_latest))::int
                 as eligible_with_current_digest,
               (count(*) filter (where eligible and not has_source_digest))::int
                 as eligible_without_source_digest,
               (count(*) filter (where eligible and not has_source_digest and vehicle))::int
                 as vehicle_bills_without_source_digest,
               (count(*) filter (where not eligible))::int as resolutions,
               (count(*) filter (where not eligible and current_on_latest))::int
                 as resolutions_with_current_digest,
               (count(*) filter (where has_source_digest and has_live_version and not current_on_latest))::int
                 as source_digest_not_current,
               (count(*) filter (where has_source_digest and not has_live_version))::int
                 as source_digest_deferred,
               (count(*) filter (where current_rows > 1))::int as multiple_current_digests,
               (array_agg(identifier order by bill_type, number)
                  filter (where has_source_digest and has_live_version and not current_on_latest))[1:${DIGEST_EXAMPLE_LIMIT}::int]
                 as source_digest_not_current_examples,
               (array_agg(identifier order by bill_type, number)
                  filter (where has_source_digest and not has_live_version))[1:${DIGEST_EXAMPLE_LIMIT}::int]
                 as source_digest_deferred_examples,
               (array_agg(identifier order by bill_type, number)
                  filter (where current_rows > 1))[1:${DIGEST_EXAMPLE_LIMIT}::int]
                 as multiple_current_digests_examples,
               (array_agg(identifier order by bill_type, number)
                  filter (where eligible and not has_source_digest and not vehicle))[1:${DIGEST_EXAMPLE_LIMIT}::int]
                 as non_vehicle_without_source_digest_examples
          from bill_facts
         group by session
         order by session`,
    digestCoverageRowSchema,
  );
  return rows.map((row) => ({
    session: row.session,
    eligibleBills: row.eligible_bills,
    eligibleWithCurrentDigest: row.eligible_with_current_digest,
    eligibleWithoutSourceDigest: row.eligible_without_source_digest,
    vehicleBillsWithoutSourceDigest: row.vehicle_bills_without_source_digest,
    resolutions: row.resolutions,
    resolutionsWithCurrentDigest: row.resolutions_with_current_digest,
    sourceDigestNotCurrent: row.source_digest_not_current,
    sourceDigestDeferred: row.source_digest_deferred,
    multipleCurrentDigests: row.multiple_current_digests,
    examples: {
      sourceDigestNotCurrent: row.source_digest_not_current_examples ?? [],
      sourceDigestDeferred: row.source_digest_deferred_examples ?? [],
      multipleCurrentDigests: row.multiple_current_digests_examples ?? [],
      nonVehicleWithoutSourceDigest: row.non_vehicle_without_source_digest_examples ?? [],
    },
  }));
}

const provenanceRowSchema = z.object({
  generator: z.string(),
  rows: countSchema,
  generated_rows: countSchema,
});

/** Every summary by generator (current or not), and how many are not official text. */
export async function readSummaryProvenance(
  executor: DatabaseExecutor,
): Promise<QaSummaryProvenance> {
  const rows = await selectRows(
    executor,
    sql`select generator::text as generator, count(*)::int as rows,
               (count(*) filter (where generator not in ('crs', 'lsa')
                                    or model is not null or prompt_version is not null))::int
                 as generated_rows
          from summaries
         group by generator
         order by generator`,
    provenanceRowSchema,
  );
  return {
    generatedRows: rows.reduce((total, row) => total + row.generated_rows, 0),
    byGenerator: Object.fromEntries(rows.map((row) => [row.generator, row.rows])),
  };
}
