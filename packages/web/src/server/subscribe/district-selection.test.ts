import { createHmac } from 'node:crypto';
import { createSecret } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { STATEHOUSE_LEGISLATORS } from '../../testing/lookup-test-data.js';
import {
  DISTRICT_SELECTION_LIFETIME_MS,
  type DistrictSelection,
  signDistrictSelection,
  toDistrictSelection,
  verifyDistrictSelection,
} from './district-selection.js';

const SECRET = createSecret('SUBSCRIBE_FORM_SECRET', 'form-secret-of-this-test-0123456789');
const OTHER_SECRET = createSecret('SUBSCRIBE_FORM_SECRET', 'another-secret-of-this-test-012345');
const NOW = Date.parse('2026-12-28T12:00:00.000Z');
const SELECTION: DistrictSelection = {
  districtIds: [
    '0199a1b2-0000-7000-8000-000000000001',
    '0199a1b2-0000-7000-8000-000000000002',
    '0199a1b2-0000-7000-8000-000000000003',
    '0199a1b2-0000-7000-8000-000000000004',
  ],
  districtCycle: '2022',
};
const signed = signDistrictSelection(SELECTION, SECRET, NOW);

/** Any payload with a signature that is right for it: what only our own bug could make. */
function signedPayload(payload: string): string {
  return `${payload}.${createHmac('sha256', SECRET.reveal()).update(payload).digest('base64url')}`;
}

describe('the signed district selection', () => {
  it('comes back as it was, until 24 hours have passed', () => {
    expect(verifyDistrictSelection(signed, SECRET, NOW)).toEqual({ ok: true, value: SELECTION });
    const lastSecond = NOW + DISTRICT_SELECTION_LIFETIME_MS - 1_000;
    expect(verifyDistrictSelection(signed, SECRET, lastSecond).ok).toBe(true);
    expect(verifyDistrictSelection(signed, SECRET, NOW + DISTRICT_SELECTION_LIFETIME_MS)).toEqual({
      ok: false,
      error: 'expired',
    });
  });

  it('refuses a change of any one character', () => {
    for (let index = 0; index < signed.length; index += 1) {
      const replacement = signed[index] === '0' ? '1' : '0';
      const changed = signed.slice(0, index) + replacement + signed.slice(index + 1);
      expect(verifyDistrictSelection(changed, SECRET, NOW).ok, `character ${index}`).toBe(false);
    }
  });

  it('refuses another secret', () => {
    expect(verifyDistrictSelection(signed, OTHER_SECRET, NOW)).toEqual({
      ok: false,
      error: 'bad-signature',
    });
  });

  it.each(['', 'v1', 'x'.repeat(1_000), '....', signed.slice(0, signed.lastIndexOf('.') + 1)])(
    'refuses %j without throwing',
    (value) => {
      expect(verifyDistrictSelection(value, SECRET, NOW).ok).toBe(false);
    },
  );

  it.each([
    ['another version', signed.replace(/^v1/, 'v2')],
    ['three districts', signed.replace(/,[^,.]+\./, '.')],
    ['one district twice', signed.replace(/000000000002/, '000000000001')],
    ['a cycle that is no year', signed.replace('.2022.', '.now.')],
  ])('refuses %s even with a right signature', (_label, value) => {
    const payload = value.slice(0, value.lastIndexOf('.'));
    expect(verifyDistrictSelection(signedPayload(payload), SECRET, NOW)).toEqual({
      ok: false,
      error: 'malformed',
    });
  });

  it('holds ids, a year and a time: nothing shaped like an address', () => {
    const [version, expires, cycle, ids, signature, ...rest] = signed.split('.');
    expect([version, cycle, ids, rest]).toEqual([
      'v1',
      '2022',
      SELECTION.districtIds.join(','),
      [],
    ]);
    expect(expires).toBe(String((NOW + DISTRICT_SELECTION_LIFETIME_MS) / 1_000));
    expect(signature).toMatch(/^[\w-]{43}$/);
    expect(signed.length).toBeLessThan(1_000);
  });

  it('takes the four districts of a lookup in seat order, the shared Senate district once', () => {
    const { representations, cycle } = STATEHOUSE_LEGISLATORS;
    const selection = toDistrictSelection(STATEHOUSE_LEGISLATORS);
    expect(selection).toEqual({
      districtIds: [
        representations.congressional.district.id,
        representations.usSenate.district.id,
        representations.stateSenate.district.id,
        representations.stateHouse.district.id,
      ],
      districtCycle: cycle,
    });
  });
});
