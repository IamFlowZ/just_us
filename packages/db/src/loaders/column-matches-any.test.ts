import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { sponsorships } from '../schema/legislation.js';
import { columnMatchesAny } from './column-matches-any.js';

const dialect = new PgDialect();

describe('columnMatchesAny', () => {
  it('binds the whole list as one array parameter', () => {
    const keys = Array.from({ length: 70_000 }, (_, index) => `C${index}`);
    const query = dialect.sqlToQuery(columnMatchesAny(sponsorships.sourceKey, keys));

    expect(query.sql).toBe('"sponsorships"."source_key" = any($1)');
    expect(query.params).toEqual([keys]);
  });
});
