/**
 * M2-17 tester: a YAML file of unexpected shape is a typed per-file outcome, never a thrown error
 * (design §5: "YAML syntax error / schema mismatch: typed per file, failed, warn"). Inputs are
 * invented; the id and file name are those of a recorded public legislator.
 */
import { describe, expect, it } from 'vitest';
import { fixtureFileRef, recordedPersonText } from '../test-support/people-repo-fixtures.js';
import { parsePersonFile } from './parse-person-file.js';

const ref = fixtureFileRef('genda');
const VALID_HEAD = 'id: ocd-person/38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd\nname: Mark Genda\n';
const JURISDICTION = 'ocd-jurisdiction/country:us/state:in/government';

function issueOf(text: string): string {
  const parsed = parsePersonFile(ref, text);
  return parsed.kind === 'issue' ? parsed.issue : 'parsed';
}

describe('parsePersonFile: unexpected shapes are typed issues', () => {
  it.each([
    ['empty file', '', 'schema-invalid'],
    ['whitespace only', '  \n\n', 'schema-invalid'],
    ['a bare scalar', '42', 'schema-invalid'],
    ['a top-level list', '- a\n- b\n', 'schema-invalid'],
    ['tab indentation', '\t\t: :', 'yaml-invalid'],
    ['unterminated flow', `${VALID_HEAD}roles: [`, 'yaml-invalid'],
    ['a duplicate key', `${VALID_HEAD}${VALID_HEAD}roles: []\n`, 'yaml-invalid'],
    ['roles is a string', `${VALID_HEAD}roles: none\n`, 'schema-invalid'],
    ['roles missing', VALID_HEAD, 'schema-invalid'],
    ['role is a scalar', `${VALID_HEAD}roles:\n- upper\n`, 'schema-invalid'],
    [
      'role without a jurisdiction',
      `${VALID_HEAD}roles:\n- type: upper\n  district: '1'\n`,
      'schema-invalid',
    ],
    [
      'an impossible calendar date',
      `${VALID_HEAD}roles:\n- type: lower\n  jurisdiction: ${JURISDICTION}\n  district: '41'\n  start_date: 2022-13-45\n`,
      'schema-invalid',
    ],
    [
      'a year-only date',
      `${VALID_HEAD}roles:\n- type: lower\n  jurisdiction: ${JURISDICTION}\n  district: '41'\n  start_date: 2022\n`,
      'schema-invalid',
    ],
    [
      'a timestamp date',
      `${VALID_HEAD}roles:\n- type: lower\n  jurisdiction: ${JURISDICTION}\n  district: '41'\n  start_date: 2022-11-09T00:00:00Z\n`,
      'schema-invalid',
    ],
    ['a binary-tagged id', 'id: !!binary abc\nname: x\nroles: []\n', 'schema-invalid'],
    [
      'an id that is not an ocd-person',
      `id: ocd-organization/x\nname: x\nroles: []\n`,
      'schema-invalid',
    ],
    [
      'a well-formed file whose id is another person',
      'id: ocd-person/00000000-0000-0000-0000-000000000000\nname: x\nroles: []\n',
      'source-id-mismatch',
    ],
  ])('%s', (_name, text, expected) => {
    expect(issueOf(text)).toBe(expected);
  });

  it('never carries the file body in a detail', () => {
    const marker = 'SECRET-MARKER-FOR-THE-TEST';
    const parsed = parsePersonFile(ref, `${VALID_HEAD}roles: ${marker}\n`);
    expect(parsed.kind).toBe('issue');
    expect(JSON.stringify(parsed)).not.toContain(marker);
    const broken = parsePersonFile(ref, `${VALID_HEAD}roles: [${marker}\n`);
    expect(JSON.stringify(broken)).not.toContain(marker);
  });

  it('a YAML alias bomb is a typed yaml-invalid issue, not a thrown ReferenceError', () => {
    const aliases = Array.from({ length: 150 }, () => '*a').join(', ');
    const bomb = `${VALID_HEAD}roles: []\na: &a [1, 2]\nb: [${aliases}]\n`;
    expect(() => parsePersonFile(ref, bomb)).not.toThrow();
    expect(issueOf(bomb)).toBe('yaml-invalid');
  });

  it('the recorded file still parses (control)', () => {
    expect(issueOf(recordedPersonText('genda'))).toBe('parsed');
  });
});
