/**
 * What a dry run hands out instead of database ids. Every ingest command shares these values, so a
 * dry run of any source reads the same sentinels.
 */

/**
 * The session id a dry run uses for a session with no row yet (nothing is written under it). The nil
 * UUID rather than a prefixed sentinel: readers filter uuid `session_id` columns with it, where a
 * non-UUID string fails (SQLSTATE 22P02) and the nil UUID simply matches no row.
 */
export const DRY_RUN_SESSION_ID = '00000000-0000-0000-0000-000000000000' as const;

/** Prefix of the ids a dry run hands out for rows it would create: `dry-run:{scope}`, `dry-run:legislator:…`. */
export const DRY_RUN_ID_PREFIX = 'dry-run:' as const;
