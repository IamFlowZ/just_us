import { describe, expect, it } from 'vitest';
import { fixtureFileRef, recordedPersonText } from '../test-support/people-repo-fixtures.js';
import { parsePersonFile } from './parse-person-file.js';

const GENDA = fixtureFileRef('genda');

describe('parsePersonFile', () => {
  it('parses a recorded file with dates and districts kept as strings', () => {
    const parsed = parsePersonFile(GENDA, recordedPersonText('genda'));
    expect(parsed).toMatchObject({
      kind: 'parsed',
      person: {
        id: 'ocd-person/38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd',
        name: 'Mark Genda',
        roles: [{ start_date: '2022-11-09', district: '41', type: 'lower' }],
      },
    });
  });

  it('reports a YAML syntax error as yaml-invalid, without quoting the body', () => {
    const text =
      'id: ocd-person/38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd\nroles: [\n  secret-line: x\n';
    const parsed = parsePersonFile(GENDA, text);
    expect(parsed).toMatchObject({
      kind: 'issue',
      issue: 'yaml-invalid',
      fileName: GENDA.fileName,
    });
    expect(parsed.kind === 'issue' ? parsed.detail : '').not.toContain('secret-line');
  });

  it('reports a duplicate key as yaml-invalid', () => {
    const text = `${recordedPersonText('genda')}name: Someone Else\n`;
    expect(parsePersonFile(GENDA, text)).toMatchObject({ kind: 'issue', issue: 'yaml-invalid' });
  });

  it('reports an unquoted year as schema-invalid (2016 is a number in YAML)', () => {
    const text = recordedPersonText('genda').replace('start_date: 2022-11-09', 'start_date: 2016');
    const parsed = parsePersonFile(GENDA, text);
    expect(parsed).toMatchObject({ kind: 'issue', issue: 'schema-invalid' });
    expect(parsed.kind === 'issue' ? parsed.detail : '').toContain('roles[0].start_date');
  });

  it('reports a file whose id is not the one in its name as source-id-mismatch', () => {
    const parsed = parsePersonFile(fixtureFileRef('zay'), recordedPersonText('genda'));
    expect(parsed).toEqual({
      kind: 'issue',
      issue: 'source-id-mismatch',
      fileName: fixtureFileRef('zay').fileName,
      detail:
        'the file declares ocd-person/38ca634d-bbf0-42f3-bf01-4d6cdcb84bbd; its name says ocd-person/85c3a6e4-8292-4e3f-a8f4-475aede6b9d6',
    });
  });

  it('reports an empty file and a list document as schema-invalid', () => {
    expect(parsePersonFile(GENDA, '')).toMatchObject({ issue: 'schema-invalid' });
    expect(parsePersonFile(GENDA, '- a\n- b\n')).toMatchObject({ issue: 'schema-invalid' });
  });
});
