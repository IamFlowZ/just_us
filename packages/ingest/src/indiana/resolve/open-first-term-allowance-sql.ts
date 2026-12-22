/**
 * The SQL twin of `open-first-term-allowance.ts`: the same three seat tests as drizzle `SQL` values,
 * for the QA sections. Builds SQL only, no I/O. The shared truth table pins both modules to the same
 * answers (`open-first-term-allowance-sql.integration.test.ts`).
 */
import { type SQL, sql } from 'drizzle-orm';
import { OPEN_BACKWARDS_START_SOURCE } from './open-first-term-allowance.js';

/** Aliases the QA SQL and the truth-table test use for a terms-shaped row. Closed set: no raw input reaches sql.raw. */
export const SEAT_TEST_ROW_ALIASES = ['t', 'candidate', 'seat_case'] as const;
/** One of {@link SEAT_TEST_ROW_ALIASES}. */
export type SeatTestRowAlias = (typeof SEAT_TEST_ROW_ALIASES)[number];

/** Column expressions the fragments compare. `votedOn` and `earliestStartOn` are supplied by the caller. */
export interface SeatTestSqlColumns {
  readonly startOn: SQL;
  readonly endOn: SQL;
  readonly startSource: SQL;
  readonly earliestStartOn: SQL;
  readonly votedOn: SQL;
}

function column(
  alias: SeatTestRowAlias,
  name: 'start_on' | 'end_on' | 'start_source' | 'legislator_id',
): SQL {
  return sql.raw(`${alias}.${name}`);
}

/** `<alias>.start_on`, `<alias>.end_on`, `<alias>.start_source` plus the two supplied expressions. */
export function seatTestColumnsOf(
  alias: SeatTestRowAlias,
  supplied: Pick<SeatTestSqlColumns, 'earliestStartOn' | 'votedOn'>,
): SeatTestSqlColumns {
  return {
    startOn: column(alias, 'start_on'),
    endOn: column(alias, 'end_on'),
    startSource: column(alias, 'start_source'),
    earliestStartOn: supplied.earliestStartOn,
    votedOn: supplied.votedOn,
  };
}

/** `(select min(e.start_on) from terms e where e.legislator_id = <alias>.legislator_id and e.removed_at is null)` */
export function earliestLiveStartOnSql(alias: SeatTestRowAlias): SQL {
  return sql`(select min(e.start_on) from terms e where e.legislator_id = ${column(alias, 'legislator_id')} and e.removed_at is null)`;
}

function endBoundHoldsSql(columns: SeatTestSqlColumns): SQL {
  return sql`(${columns.endOn} is null or ${columns.votedOn} <= ${columns.endOn})`;
}

/** `(<startOn> <= <votedOn> and (<endOn> is null or <votedOn> <= <endOn>))`, mirroring termSeatsOn. */
export function termSeatsOnSql(columns: SeatTestSqlColumns): SQL {
  return sql`(${columns.startOn} <= ${columns.votedOn} and ${endBoundHoldsSql(columns)})`;
}

/**
 * `(<startOn> = <earliestStartOn> and <startSource> = 'derived')`, mirroring isOpenBackwardsTerm. A null
 * earliest start makes the equality unknown, so the test is not true, as in TypeScript.
 */
export function isOpenBackwardsTermSql(columns: SeatTestSqlColumns): SQL {
  return sql`(${columns.startOn} = ${columns.earliestStartOn} and ${columns.startSource} = ${sql.raw(`'${OPEN_BACKWARDS_START_SOURCE}'`)})`;
}

/** `((<startOn> <= <votedOn> or <isOpenBackwardsTermSql>) and (<endOn> is null or <votedOn> <= <endOn>))`. */
export function termSeatsOnWithOpenFirstTermSql(columns: SeatTestSqlColumns): SQL {
  return sql`((${columns.startOn} <= ${columns.votedOn} or ${isOpenBackwardsTermSql(columns)}) and ${endBoundHoldsSql(columns)})`;
}
