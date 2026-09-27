import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  formatSchemaIssuePath,
  formatSchemaIssues,
  summarizeSchemaIssues,
} from './schema-issues.js';

function failedParse(schema: z.ZodType, input: unknown): z.ZodError {
  const parsed = schema.safeParse(input);
  if (parsed.success) {
    throw new Error('expected the parse to fail');
  }
  return parsed.error;
}

describe('formatSchemaIssuePath', () => {
  it('renders dotted keys, bracketed indexes, quoted non-identifiers, and the root', () => {
    expect(formatSchemaIssuePath(['members', 0, 'bioguideId'])).toBe('members[0].bioguideId');
    expect(formatSchemaIssuePath([0, 'name'])).toBe('[0].name');
    expect(formatSchemaIssuePath(['member', '@_lis_member_id'])).toBe('member["@_lis_member_id"]');
    expect(formatSchemaIssuePath(['question', '#text'])).toBe('question["#text"]');
    expect(formatSchemaIssuePath([])).toBe('(root)');
    expect(formatSchemaIssuePath([Symbol('tag')])).toBe('[Symbol(tag)]');
  });
});

describe('summarizeSchemaIssues', () => {
  const memberListSchema = z.object({
    members: z.array(z.object({ bioguideId: z.string(), name: z.string() })),
  });

  it('keeps path, code and message, never the input value', () => {
    const error = failedParse(memberListSchema, {
      members: [{ bioguideId: 7, name: '200 W Washington St' }],
    });
    const [first] = summarizeSchemaIssues(error);
    expect(first).toEqual({
      path: 'members[0].bioguideId',
      code: 'invalid_type',
      message: 'Invalid input: expected string, received number',
    });
    expect(JSON.stringify(summarizeSchemaIssues(error))).not.toContain('Washington');
  });

  it('keeps the first five issues by default and honours an explicit limit', () => {
    const sevenBadMembers = Array.from({ length: 7 }, () => ({ bioguideId: 1, name: 'x' }));
    const error = failedParse(memberListSchema, { members: sevenBadMembers });
    expect(error.issues).toHaveLength(7);
    const summaries = summarizeSchemaIssues(error);
    expect(summaries.map((summary) => summary.path)).toEqual([
      'members[0].bioguideId',
      'members[1].bioguideId',
      'members[2].bioguideId',
      'members[3].bioguideId',
      'members[4].bioguideId',
    ]);
    expect(summarizeSchemaIssues(error, 2)).toHaveLength(2);
    expect(summarizeSchemaIssues(error, 0)).toEqual([]);
    expect(() => summarizeSchemaIssues(error, -1)).toThrow(RangeError);
  });

  it('scrubs a street address that a custom message echoes', () => {
    const schema = z.string().refine(() => false, { message: 'bad value 101 W Ohio St' });
    const [summary] = summarizeSchemaIssues(failedParse(schema, 'x'));
    expect(summary?.message).toBe('bad value [redacted-address]');
    expect(summary?.path).toBe('(root)');
  });

  it('formats summaries for an error message', () => {
    expect(
      formatSchemaIssues([
        { path: 'a', code: 'invalid_type', message: 'first' },
        { path: 'b[0]', code: 'too_small', message: 'second' },
      ]),
    ).toBe('a: first; b[0]: second');
  });
});
