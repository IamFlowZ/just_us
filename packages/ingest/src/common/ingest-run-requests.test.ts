import { describe, expect, it } from 'vitest';
import { apiRequestsOnUtcDay, METER_ONLY_COUNT_KEYS } from './ingest-run-requests.js';

const DAY = '2026-10-05';

describe('apiRequestsOnUtcDay (M1-12 AC9)', () => {
  it.each([
    [
      'new keys, last day is the day',
      '2026-10-03T23:00:00Z',
      { apiRequests: 18, apiRequestsLastUtcDay: DAY, apiRequestsOnLastUtcDay: 3 },
      3,
    ],
    [
      'new keys, last day before it',
      '2026-10-04T10:00:00Z',
      { apiRequests: 9, apiRequestsLastUtcDay: '2026-10-04', apiRequestsOnLastUtcDay: 9 },
      0,
    ],
    [
      'new keys win over a legacy spill',
      '2026-10-04T23:00:00Z',
      {
        apiRequests: 9,
        apiRequestsLastUtcDay: '2026-10-04',
        apiRequestsOnLastUtcDay: 9,
        apiRequestsAfterStartDay: 4,
      },
      0,
    ],
    ['legacy, started on the day', '2026-10-05T01:00:00Z', { apiRequests: 7 }, 7],
    [
      'legacy, started the day before',
      '2026-10-04T23:00:00Z',
      { apiRequests: 30, apiRequestsAfterStartDay: 4 },
      4,
    ],
    [
      'legacy, started two days before',
      '2026-10-03T23:00:00Z',
      { apiRequests: 30, apiRequestsAfterStartDay: 4 },
      0,
    ],
    ['no counts', '2026-10-05T01:00:00Z', {}, 0],
    ['malformed', '2026-10-05T01:00:00Z', { apiRequests: 'many' }, 0],
    ['not an object', '2026-10-05T01:00:00Z', null, 0],
  ] as const)('%s', (_label, startedAt, counts, expected) => {
    expect(apiRequestsOnUtcDay(counts, new Date(startedAt), DAY)).toBe(expected);
  });

  it('the run store keeps exactly the meter-only keys', () => {
    expect(METER_ONLY_COUNT_KEYS).toEqual([
      'apiRequestsLastUtcDay',
      'apiRequestsOnLastUtcDay',
      'apiRequestsAfterStartDay',
    ]);
  });
});
