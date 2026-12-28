import { describe, expect, it } from 'vitest';
import { DIGEST_CAPTURES } from '../captures.js';
import { FIXTURE_WINDOW, fixtureRecords, readFixture } from '../testing/digest-fixtures.js';
import { parseDumps, parseHost, summarizeAlerts } from './host-captures.js';

describe('parseDumps', () => {
  it('counts the nights of the week and compares sizes', () => {
    expect(parseDumps(readFixture(DIGEST_CAPTURES.dumps), FIXTURE_WINDOW)).toEqual({
      ok: true,
      value: {
        inWindow: 7,
        newest: { at: '2026-12-28T08:15:11.000Z', bytes: 13_618_656 },
        oldestInWindowBytes: 13_402_110,
      },
    });
  });

  it("reads the CLI's null as no dump", () => {
    expect(parseDumps('null\n', FIXTURE_WINDOW)).toEqual({
      ok: true,
      value: { inWindow: 0, newest: null, oldestInWindowBytes: null },
    });
  });

  it.each(['', '[{"key":"a"}]', '{}'])('refuses %j', (text) => {
    expect(parseDumps(text, FIXTURE_WINDOW)).toEqual({ ok: false, error: 'capture-malformed' });
  });
});

describe('parseHost', () => {
  const disk = readFixture(DIGEST_CAPTURES.disk);
  const memory = readFixture(DIGEST_CAPTURES.memory);

  it('reads df and free', () => {
    expect(parseHost(disk, memory)).toEqual({
      ok: true,
      value: {
        disk: { totalBytes: 105_087_164_416, availableBytes: 93_301_731_328 },
        memory: { totalBytes: 4_096_294_912, availableBytes: 3_287_597_056 },
        swap: { totalBytes: 0, usedBytes: 0 },
      },
    });
  });

  it.each([
    ['', memory],
    [disk, ''],
    [disk, 'Mem: 1 2 3'],
  ])('refuses other output', (diskText, memoryText) => {
    expect(parseHost(diskText, memoryText)).toEqual({ ok: false, error: 'capture-malformed' });
  });
});

describe('summarizeAlerts', () => {
  it('groups by unit, newest first', async () => {
    const section = summarizeAlerts(
      await fixtureRecords(DIGEST_CAPTURES.alerts),
      readFixture(DIGEST_CAPTURES.failedUnits),
      FIXTURE_WINDOW,
    );
    expect(section).toEqual({
      alerts: [
        {
          subject: 'just-us-site-release.service',
          summary:
            'just-us-site-release.service failed (exit-code 1); see just-us-logs --unit site-release',
          count: 1,
          lastAt: '2026-12-24T09:03:01.000Z',
        },
        {
          subject: 'just-us-ingest-federal.service',
          summary:
            'just-us-ingest-federal.service failed (timeout 15); see just-us-logs --unit ingest-federal',
          count: 2,
          lastAt: '2026-12-23T23:18:00.000Z',
        },
      ],
      failedUnitsNow: ['just-us-ingest-federal.service'],
    });
  });

  it('reads alerts from the previous digest on, also outside the week', async () => {
    const records = await fixtureRecords(DIGEST_CAPTURES.alerts);
    const later = { ...FIXTURE_WINDOW, alertsSinceAt: '2026-12-24T09:03:01.000Z' };
    expect(summarizeAlerts(records, '', later).alerts).toHaveLength(1);
    const earlier = records.map((record) => ({ ...record, at: new Date('2026-12-01T00:00:00Z') }));
    const silentWeeks = { ...FIXTURE_WINDOW, alertsSinceAt: '2026-11-30T12:00:00.000Z' };
    expect(summarizeAlerts(earlier, '\n', silentWeeks)).toMatchObject({ failedUnitsNow: [] });
    expect(summarizeAlerts(earlier, '\n', silentWeeks).alerts).toHaveLength(2);
  });
});
