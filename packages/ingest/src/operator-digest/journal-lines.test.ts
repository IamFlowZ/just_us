import { describe, expect, it } from 'vitest';
import { DIGEST_CAPTURES } from './captures.js';
import { readJournalRecords } from './journal-lines.js';
import { fixtureRecords, linesOf } from './testing/digest-fixtures.js';

describe('readJournalRecords', () => {
  it('reads journalctl output, skipping lines that are not JSON logs', async () => {
    const records = await fixtureRecords(DIGEST_CAPTURES.lookups);
    // 15 entries, one of them plain text.
    expect(records).toHaveLength(14);
    expect(records[0]?.at.toISOString()).toBe('2026-12-21T00:00:00.000Z');
    expect(records[0]?.record).toMatchObject({ outcome: 'resolved' });
  });

  it('keeps a line over 4,096 bytes (journalctl --all)', async () => {
    const records = await fixtureRecords(DIGEST_CAPTURES.lookups);
    const long = records.filter(({ record }) => JSON.stringify(record).length > 4_096);
    expect(long).toHaveLength(1);
    expect(long[0]?.record).toMatchObject({ outcome: 'census-unavailable' });
  });

  it.each([
    ['bytes', [123, 125]],
    ['null', null],
    ['nothing', undefined],
  ])('skips a message that is %s', async (_name, message) => {
    const line = JSON.stringify({ __REALTIME_TIMESTAMP: '1797811200000000', MESSAGE: message });
    expect(await readJournalRecords(linesOf(`${line}\n`))).toEqual({ ok: true, value: [] });
  });

  it.each(['-- No entries --', '{"MESSAGE":"{}"}', '{"__REALTIME_TIMESTAMP":17,"MESSAGE":"{}"}'])(
    'refuses %j',
    async (line) => {
      expect(await readJournalRecords(linesOf(line))).toEqual({
        ok: false,
        error: 'capture-malformed',
      });
    },
  );

  it('accepts an empty capture', async () => {
    expect(await readJournalRecords(linesOf(''))).toEqual({ ok: true, value: [] });
  });
});
