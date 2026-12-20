import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES, WebStoredDataInvalidError } from '../errors.js';
import { parseSponsorshipRole, SPONSORSHIP_ROLES } from './sponsorship-roles.js';

const LOCATION = { table: 'sponsorships', naturalKey: 'hb-1001-2026 x', column: 'role' } as const;

describe('parseSponsorshipRole', () => {
  it.each(SPONSORSHIP_ROLES)('accepts %s', (role) => {
    expect(parseSponsorshipRole(role, LOCATION)).toBe(role);
  });

  it.each(['Author', 'primary', '', 'co-author'])(
    'throws WEB_STORED_DATA_INVALID on %j',
    (role) => {
      try {
        parseSponsorshipRole(role, LOCATION);
        expect.unreachable();
      } catch (error) {
        expect(error).toBeInstanceOf(WebStoredDataInvalidError);
        expect((error as WebStoredDataInvalidError).code).toBe(
          WEB_ERROR_CODES.WEB_STORED_DATA_INVALID,
        );
        expect((error as WebStoredDataInvalidError).location).toEqual(LOCATION);
      }
    },
  );
});
