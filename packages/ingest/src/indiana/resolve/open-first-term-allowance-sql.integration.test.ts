/**
 * M2-21: the SQL seat-test fragments evaluated in Postgres over the shared truth table, so the QA SQL
 * and the resolver's TypeScript cannot drift. No table is written.
 */
import { useTestDatabase } from '@just-us/db/testing';
import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SEAT_TEST_TRUTH_TABLE } from '../test-support/seat-test-truth-table.js';
import {
  isOpenBackwardsTermSql,
  seatTestColumnsOf,
  termSeatsOnSql,
  termSeatsOnWithOpenFirstTermSql,
} from './open-first-term-allowance-sql.js';

const resultRowSchema = z.object({
  case_index: z.number().int(),
  strict: z.boolean(),
  open_backwards: z.boolean(),
  with_allowance: z.boolean(),
});

describe('seat-test SQL fragments against the shared truth table (M2-21)', () => {
  const database = useTestDatabase();

  it('every row evaluates in Postgres as the TypeScript helpers do', async () => {
    const rows = sql.join(
      SEAT_TEST_TRUTH_TABLE.map(
        (seatCase, index): SQL =>
          sql`(${index}::int, ${seatCase.startOn}::date, ${seatCase.endOn}::date, ${seatCase.startSource}::term_date_source, ${seatCase.earliestStartOn}::date, ${seatCase.votedOn}::date)`,
      ),
      sql`, `,
    );
    const columns = seatTestColumnsOf('seat_case', {
      earliestStartOn: sql`seat_case.earliest_start_on`,
      votedOn: sql`seat_case.voted_on`,
    });
    // `is true`: a fragment that is unknown (null) in SQL is "not true", as a where clause reads it.
    const result = await database.db.execute(
      sql`select seat_case.case_index,
                 (${termSeatsOnSql(columns)}) is true as strict,
                 (${isOpenBackwardsTermSql(columns)}) is true as open_backwards,
                 (${termSeatsOnWithOpenFirstTermSql(columns)}) is true as with_allowance
            from (values ${rows}) as seat_case(case_index, start_on, end_on, start_source, earliest_start_on, voted_on)
           order by seat_case.case_index`,
    );
    const parsed = z.array(resultRowSchema).parse(result.rows);
    expect(
      parsed.map((row) => ({
        name: SEAT_TEST_TRUTH_TABLE[row.case_index]?.name,
        expected: {
          strict: row.strict,
          openBackwards: row.open_backwards,
          withAllowance: row.with_allowance,
        },
      })),
    ).toEqual(
      SEAT_TEST_TRUTH_TABLE.map((seatCase) => ({
        name: seatCase.name,
        expected: seatCase.expected,
      })),
    );
  });
});
