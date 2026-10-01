import { describe, expect, it } from 'vitest';
import { createReplayHttpClient } from '../testing/federal-fixtures.js';
import { clerkRollCallUrl, createHouseClerkClient, isHouseClerkUrl } from './house-clerk-client.js';

describe('clerkRollCallUrl', () => {
  it('pads roll numbers to three digits', () => {
    expect(clerkRollCallUrl(2026, 7).href).toBe('https://clerk.house.gov/evs/2026/roll007.xml');
    expect(clerkRollCallUrl(2026, 314).href).toBe('https://clerk.house.gov/evs/2026/roll314.xml');
    expect(clerkRollCallUrl(2026, 1000).href).toBe('https://clerk.house.gov/evs/2026/roll1000.xml');
    expect(() => clerkRollCallUrl(2026, 0)).toThrow(RangeError);
  });

  it('recognises the Clerk host only', () => {
    expect(isHouseClerkUrl(new URL('https://clerk.house.gov/evs/2026/roll100.xml'))).toBe(true);
    expect(isHouseClerkUrl(new URL('https://example.com/evs/2026/roll100.xml'))).toBe(false);
  });
});

describe('createHouseClerkClient', () => {
  it('parses a roll call with its recorded votes as an array', async () => {
    const client = createHouseClerkClient(createReplayHttpClient().http);
    const result = await client.getRollCall(clerkRollCallUrl(2026, 100));
    expect(result.ok).toBe(true);
    const rollCall = result.ok ? result.value.value : undefined;
    expect(rollCall?.['vote-metadata']['rollcall-num']).toBe(100);
    expect(rollCall?.['vote-metadata']['legis-num']).toBe('H R 5103');
    expect(
      rollCall?.['vote-data']['recorded-vote'].filter(
        (vote) => vote.legislator['@_state'] === 'IN',
      ),
    ).toHaveLength(9);
  });

  it('returns not-found for a roll call that does not exist yet', async () => {
    const client = createHouseClerkClient(createReplayHttpClient().http);
    const result = await client.getRollCall(clerkRollCallUrl(2026, 315));
    expect(result.ok ? 'ok' : result.error.kind).toBe('not-found');
  });
});
