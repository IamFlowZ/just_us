import { describe, expect, it } from 'vitest';
import { findReadOnlyViolations, type RolePrivilegeReport } from './read-only-role.js';

const CLEAN_REPORT: RolePrivilegeReport = {
  roleName: 'justus_web',
  isSuperuser: false,
  writableTables: [],
  writableSequences: [],
  readablePrivateTables: [],
  deletableTables: [],
  ownsObjects: false,
};

describe('findReadOnlyViolations', () => {
  it('accepts a role that cannot write and cannot read private tables', () => {
    expect(findReadOnlyViolations(CLEAN_REPORT)).toEqual([]);
  });

  it('rejects a superuser', () => {
    expect(findReadOnlyViolations({ ...CLEAN_REPORT, isSuperuser: true })).toEqual([
      'justus_web is a superuser',
    ]);
  });

  it('names every writable table', () => {
    expect(
      findReadOnlyViolations({ ...CLEAN_REPORT, writableTables: ['bills', 'ingest_runs'] }),
    ).toEqual(['can write bills', 'can write ingest_runs']);
  });

  it('names every sequence the role can advance or set', () => {
    expect(
      findReadOnlyViolations({ ...CLEAN_REPORT, writableSequences: ['web_probe.counter_seq'] }),
    ).toEqual(['can advance or set the sequence web_probe.counter_seq']);
  });

  it('names every readable private table', () => {
    expect(
      findReadOnlyViolations({ ...CLEAN_REPORT, readablePrivateTables: ['subscribers'] }),
    ).toEqual(['can read the private table subscribers']);
  });

  it('lists every problem at once, superuser first', () => {
    expect(
      findReadOnlyViolations({
        roleName: 'justus',
        isSuperuser: true,
        writableTables: ['bills'],
        writableSequences: [],
        readablePrivateTables: ['sends'],
        deletableTables: ['bills'],
        ownsObjects: true,
      }),
    ).toEqual(['justus is a superuser', 'can write bills', 'can read the private table sends']);
  });
});
