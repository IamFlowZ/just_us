import { describe, expect, it } from 'vitest';
import {
  buildPerProcessTestRoleName,
  perProcessTestWebLoginRole,
  READ_MODEL_TEST_WEB_LOGIN_ROLE,
  TEST_WEB_LOGIN_ROLE,
} from './web-login-role-for-tests.js';

describe('buildPerProcessTestRoleName (M2-19)', () => {
  it('appends the process id, so two processes never share a role', () => {
    expect(buildPerProcessTestRoleName('justus_web_build', 4242)).toBe('justus_web_build_4242');
    expect(buildPerProcessTestRoleName('justus_web_build', 4243)).not.toBe(
      buildPerProcessTestRoleName('justus_web_build', 4242),
    );
  });

  it.each([
    ['an upper-case letter', 'Justus_web'],
    ['a hyphen', 'justus-web'],
    ['a leading digit', '9justus'],
    ['an empty prefix', ''],
    ['a quote', 'justus"web'],
  ])('refuses a prefix with %s', (_label, prefix) => {
    expect(() => buildPerProcessTestRoleName(prefix, 1)).toThrow(RangeError);
  });

  it.each([-1, 1.5, Number.NaN])('refuses the process id %d', (processId) => {
    expect(() => buildPerProcessTestRoleName('justus_web', processId)).toThrow(RangeError);
  });

  it('accepts exactly 63 characters and refuses a name Postgres would truncate', () => {
    expect(buildPerProcessTestRoleName('a'.repeat(58), 1234)).toHaveLength(63);
    expect(() => buildPerProcessTestRoleName('a'.repeat(59), 1234)).toThrow(/longer than 63/);
  });
});

describe('the shared test roles are per process', () => {
  it('names them after this process', () => {
    expect(TEST_WEB_LOGIN_ROLE.roleName).toBe(`justus_web_m2_04_integration_${process.pid}`);
    expect(READ_MODEL_TEST_WEB_LOGIN_ROLE.roleName).toBe(
      `justus_web_m2_05_integration_${process.pid}`,
    );
    expect(perProcessTestWebLoginRole('justus_web_x', 'pw')).toEqual({
      roleName: `justus_web_x_${process.pid}`,
      password: 'pw',
    });
  });
});
