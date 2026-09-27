/**
 * Round 2 (delta): `managedColumnsFromPayload` behaviour around `excludedKeys` that round 1's
 * `managed-columns.test.ts` does not exercise (multiple exclusions, null-valued and absent keys,
 * a fully-excluded payload, redundant loader-owned exclusions, and key-order preservation).
 */
import { describe, expect, it } from 'vitest';
import { managedColumnsFromPayload } from './managed-columns.js';

describe('managedColumnsFromPayload: excludedKeys', () => {
  it('drops every key named in excludedKeys, however many are given', () => {
    const payload = {
      source: 'congress_gov',
      sourceId: 'B001',
      slug: 'member-b001',
      displayName: 'Member B001',
      party: 'Republican',
    };
    expect(managedColumnsFromPayload(payload, ['source', 'sourceId', 'slug'])).toEqual([
      'displayName',
      'party',
    ]);
  });

  it('excludes a key even when its value is null, not only when it is present and truthy', () => {
    const payload = { displayName: 'Member B001', email: null, party: 'Republican' };
    expect(managedColumnsFromPayload(payload, ['email'])).toEqual(['displayName', 'party']);
  });

  it('is a no-op for an excluded key the payload does not carry at runtime', () => {
    const payload: { displayName: string; nickname?: string } = { displayName: 'Member B001' };
    expect(managedColumnsFromPayload(payload, ['nickname'])).toEqual(['displayName']);
  });

  it('returns an empty list when every key the payload carries is excluded', () => {
    const payload = { slug: 'member-b001', displayName: 'Member B001' };
    expect(managedColumnsFromPayload(payload, ['slug', 'displayName'])).toEqual([]);
  });

  it('excludes a loader-owned key whether or not it is also named in excludedKeys', () => {
    const payload = { id: '00000000-0000-0000-0000-000000000001', displayName: 'Member B001' };
    expect(managedColumnsFromPayload(payload, ['id'])).toEqual(['displayName']);
    expect(managedColumnsFromPayload(payload, [])).toEqual(['displayName']);
  });

  it('preserves the payload key order around a removed middle key', () => {
    const payload = { a: 1, b: 2, c: 3, d: 4 };
    expect(managedColumnsFromPayload(payload, ['b'])).toEqual(['a', 'c', 'd']);
  });
});
