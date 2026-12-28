import { SUBSCRIBER_WRITER_TABLES } from '@just-us/db';
import { describe, expect, it } from 'vitest';
import type { RolePrivilegeReport } from './read-only-role.js';
import { findSubscriberWriterViolations } from './subscriber-database.js';

const WRITER: RolePrivilegeReport = {
  roleName: 'justus_subscriber',
  isSuperuser: false,
  ownsObjects: false,
  writableTables: SUBSCRIBER_WRITER_TABLES,
  deletableTables: [],
  writableSequences: [],
  readablePrivateTables: SUBSCRIBER_WRITER_TABLES,
};

describe('findSubscriberWriterViolations', () => {
  it('accepts exactly the three tables', () => {
    expect(findSubscriberWriterViolations(WRITER)).toEqual([]);
  });

  it.each([
    [{ isSuperuser: true }, 'justus_subscriber is a superuser'],
    [{ ownsObjects: true }, 'justus_subscriber owns database objects'],
    [{ writableTables: SUBSCRIBER_WRITER_TABLES.slice(1) }, 'cannot write subscribers'],
    [{ writableTables: [...SUBSCRIBER_WRITER_TABLES, 'sends'] }, 'can write sends'],
    [{ deletableTables: ['subscribers'] }, 'can delete from subscribers'],
    [{ writableSequences: ['a_seq'] }, 'can advance or set the sequence a_seq'],
    [
      { readablePrivateTables: [...SUBSCRIBER_WRITER_TABLES, 'sends'] },
      'can read the private table sends',
    ],
  ])('refuses %o', (change, violation) => {
    expect(findSubscriberWriterViolations({ ...WRITER, ...change })).toEqual([violation]);
  });
});
