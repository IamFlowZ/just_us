/** QA: the checks of `ingest qa`, run in process (M2-26 §4.3). A failing check is content, not an error. */
import { type DatabaseExecutor, RUN_STATUSES, SOURCE_SYSTEMS } from '@just-us/db';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { QaCheck } from '../../qa/qa-report.js';
import { selectRows } from '../../qa/sections/sql-rows.js';
import type { QaSection } from '../digest-model.js';
import { type DigestText, type RunReference, toDigestText, toRunList } from '../digest-text.js';

const MAX_DETAIL_LENGTH = 200;

const failedRunSchema = z.object({
  id: z.string(),
  source: z.enum(SOURCE_SYSTEMS),
  status: z.enum(RUN_STATUSES),
});

/** The runs behind QA's `latest-runs-succeeded`, chosen as QA chooses them (qa/sections/ingest-runs.ts). */
export async function readFailedLatestRuns(
  executor: DatabaseExecutor,
): Promise<readonly RunReference[]> {
  return selectRows(
    executor,
    sql`
      select latest.id, latest.source, latest.status
      from (
        select distinct on (source, scope)
          id::text as id, source::text as source, scope, status::text as status
        from ingest_runs
        where source::text <> 'access_log'
        order by source, scope, started_at desc, id desc
      ) latest
      where latest.status = 'failed'
      order by latest.source, latest.scope`,
    failedRunSchema,
  );
}

/** QA's own text for this check quotes each run's error, which quotes the source: it is not printed. */
function describeFailedRuns(runs: readonly RunReference[]): DigestText {
  // Empty only when the run was replaced between the two reads.
  return runs.length === 0
    ? toDigestText('a latest run failed', MAX_DETAIL_LENGTH)
    : toRunList(runs);
}

/** Pure. */
export function summarizeQa(
  checks: readonly QaCheck[],
  failedLatestRuns: readonly RunReference[],
): QaSection {
  return {
    checks: checks.map(({ id, status, observed, expectation }) => ({
      id,
      status,
      detail:
        status === 'pass'
          ? null
          : {
              observed:
                id === 'latest-runs-succeeded'
                  ? describeFailedRuns(failedLatestRuns)
                  : toDigestText(observed, MAX_DETAIL_LENGTH),
              expectation: toDigestText(expectation, MAX_DETAIL_LENGTH),
            },
    })),
  };
}
