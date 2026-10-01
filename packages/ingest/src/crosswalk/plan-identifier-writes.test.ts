import { describe, expect, it } from 'vitest';
import type { DesiredIdentifier } from './map-legislator-identifiers.js';
import { type ExistingIdentifier, planIdentifierWrites } from './plan-identifier-writes.js';

const young = (scheme: DesiredIdentifier['scheme'], value: string): DesiredIdentifier => ({
  legislatorId: 'id-young',
  scheme,
  value,
});

describe('planIdentifierWrites', () => {
  it('inserts new rows', () => {
    const plan = planIdentifierWrites([young('lis', 'S391'), young('bioguide', 'Y000064')], []);
    expect(plan).toEqual({
      writes: [young('lis', 'S391'), young('bioguide', 'Y000064')],
      newRows: 2,
      unchanged: 0,
      conflicts: [],
    });
  });

  it('skips rows already stored with the same value', () => {
    const existing: ExistingIdentifier[] = [
      { legislatorId: 'id-young', scheme: 'lis', value: 'S391' },
    ];
    const plan = planIdentifierWrites([young('lis', 'S391')], existing);
    expect(plan).toEqual({ writes: [], newRows: 0, unchanged: 1, conflicts: [] });
  });

  it('updates a changed value in place', () => {
    const existing: ExistingIdentifier[] = [
      { legislatorId: 'id-young', scheme: 'fec', value: 'H0IN09070' },
    ];
    const plan = planIdentifierWrites([young('fec', 'S6IN00191')], existing);
    expect(plan).toEqual({
      writes: [young('fec', 'S6IN00191')],
      newRows: 0,
      unchanged: 0,
      conflicts: [],
    });
  });

  it('never writes a (scheme, value) held by another legislator', () => {
    const existing: ExistingIdentifier[] = [
      { legislatorId: 'id-other', scheme: 'lis', value: 'S391' },
    ];
    const plan = planIdentifierWrites(
      [young('lis', 'S391'), young('bioguide', 'Y000064')],
      existing,
    );
    expect(plan.conflicts).toEqual([
      { desired: young('lis', 'S391'), heldByLegislatorId: 'id-other' },
    ]);
    expect(plan.writes).toEqual([young('bioguide', 'Y000064')]);
  });

  it('treats two legislators claiming one (scheme, value) as conflicts', () => {
    const banks: DesiredIdentifier = { legislatorId: 'id-banks', scheme: 'lis', value: 'S391' };
    const plan = planIdentifierWrites([young('lis', 'S391'), banks], []);
    expect(plan.writes).toEqual([]);
    expect(plan.conflicts).toEqual([
      { desired: young('lis', 'S391'), heldByLegislatorId: 'id-banks' },
      { desired: banks, heldByLegislatorId: 'id-young' },
    ]);
  });

  it('never plans a delete: stored schemes it does not mention are left alone', () => {
    const existing: ExistingIdentifier[] = [
      { legislatorId: 'id-young', scheme: 'openstates', value: 'ocd-person/x' },
      { legislatorId: 'id-young', scheme: 'lis', value: 'S391' },
    ];
    const plan = planIdentifierWrites([young('lis', 'S391')], existing);
    expect(plan).toEqual({ writes: [], newRows: 0, unchanged: 1, conflicts: [] });
  });
});
