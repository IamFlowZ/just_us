import { hasErrorCode } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { WEB_ERROR_CODES } from '../src/server/errors.js';
import {
  type ExistingRoleState,
  findExistingRoleRefusal,
  parseWebLoginRole,
} from './web-login-role.js';

const OWNER = 'postgres://justus:justus@localhost:5433/justus';

function problemOf(webUrl: string): string {
  try {
    parseWebLoginRole(webUrl, OWNER);
  } catch (error) {
    expect(hasErrorCode(error, WEB_ERROR_CODES.WEB_ROLE_SCRIPT_INVALID_URL)).toBe(true);
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected parseWebLoginRole to throw');
}

describe('parseWebLoginRole', () => {
  it('reads the role and the (percent-decoded) password', () => {
    expect(
      parseWebLoginRole('postgres://justus_web:p%40ss%3Aword@localhost:5433/justus', OWNER),
    ).toEqual({ roleName: 'justus_web', password: 'p@ss:word' });
  });

  it('refuses the owner’s user: the site must never read as the owner', () => {
    expect(problemOf('postgres://justus:other@localhost:5433/justus')).toContain('is the owner');
  });

  it('refuses a URL without a user or without a password, never echoing a password', () => {
    expect(problemOf('postgres://localhost:5433/justus')).toContain('names no user');
    expect(problemOf('postgres://justus_web@localhost:5433/justus')).toContain('no password');
  });

  it('refuses a user that is not a plain lower-case identifier', () => {
    const message = problemOf('postgres://Web%22Role:secret-value@localhost:5433/justus');
    expect(message).toContain('lower-case identifier');
    expect(message).not.toContain('secret-value');
  });
});

describe('parseWebLoginRole refuses the reader group as the login user', () => {
  it('names the group role and never the password', () => {
    const message = problemOf('postgres://justus_web_reader:group-secret@localhost:5433/justus');
    expect(message).toContain('NOLOGIN group role');
    expect(message).not.toContain('group-secret');
  });
});

describe('findExistingRoleRefusal', () => {
  const plain: ExistingRoleState = {
    roleName: 'justus_web',
    isSuperuser: false,
    canCreateRoles: false,
    canCreateDatabases: false,
    canReplicate: false,
    bypassesRowSecurity: false,
    ownsObjects: false,
  };

  it('allows an unprivileged role that owns nothing', () => {
    expect(findExistingRoleRefusal(plain)).toBeUndefined();
  });

  it('refuses the reader group role', () => {
    expect(findExistingRoleRefusal({ ...plain, roleName: 'justus_web_reader' })).toContain(
      'NOLOGIN group role',
    );
  });

  it.each([
    ['isSuperuser', 'SUPERUSER'],
    ['canCreateRoles', 'CREATEROLE'],
    ['canCreateDatabases', 'CREATEDB'],
    ['canReplicate', 'REPLICATION'],
    ['bypassesRowSecurity', 'BYPASSRLS'],
  ] as const)('refuses a role with %s, naming %s', (attribute, keyword) => {
    expect(findExistingRoleRefusal({ ...plain, [attribute]: true })).toContain(keyword);
  });

  it('refuses a role that owns objects', () => {
    expect(findExistingRoleRefusal({ ...plain, ownsObjects: true })).toContain(
      'owns database objects',
    );
  });
});
