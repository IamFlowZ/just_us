import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_SCHEMA_ISSUE_LIMIT,
  formatSchemaIssuePath,
  formatSchemaIssues,
  ROOT_SCHEMA_ISSUE_PATH,
  summarizeSchemaIssues,
} from './schema-issues.js';

/**
 * Acceptance criterion: "Responses are parsed through a caller-supplied zod schema; a parse
 * failure produces a typed error that includes the endpoint and the first issues." This exercises
 * the shared summariser (exported per the M1-06 cross-card request) directly against real zod
 * errors, independent of HttpSchemaMismatchError's own tests.
 */
describe('summarizeSchemaIssues — output shape', () => {
  const memberListSchema = z.object({
    members: z.array(z.object({ bioguideId: z.string(), name: z.string() })),
  });

  function parseFailure(input: unknown): z.ZodError {
    const result = memberListSchema.safeParse(input);
    if (result.success) {
      throw new Error('test setup expected safeParse to fail');
    }
    return result.error;
  }

  it('summarizes each issue as { path, code, message }', () => {
    const error = parseFailure({ members: [{ bioguideId: 42, name: 'Jim' }] });
    const issues = summarizeSchemaIssues(error);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: 'members[0].bioguideId' });
    expect(typeof issues[0]?.code).toBe('string');
    expect(typeof issues[0]?.message).toBe('string');
  });

  it('keeps only the first DEFAULT_SCHEMA_ISSUE_LIMIT issues, in document order, by default', () => {
    const badMembers = Array.from({ length: 7 }, () => ({ bioguideId: 1, name: 2 }));
    const error = parseFailure({ members: badMembers });
    const issues = summarizeSchemaIssues(error);
    expect(issues.length).toBeLessThanOrEqual(DEFAULT_SCHEMA_ISSUE_LIMIT);
    expect(issues).toHaveLength(DEFAULT_SCHEMA_ISSUE_LIMIT);
    expect(issues[0]?.path).toBe('members[0].bioguideId');
  });

  it('honours a caller-supplied limit', () => {
    const badMembers = Array.from({ length: 3 }, () => ({ bioguideId: 1, name: 2 }));
    const error = parseFailure({ members: badMembers });
    expect(summarizeSchemaIssues(error, 2)).toHaveLength(2);
    expect(summarizeSchemaIssues(error, 0)).toHaveLength(0);
  });

  it('rejects a negative or non-integer limit as a programmer error', () => {
    const error = parseFailure({ members: 'not-an-array' });
    expect(() => summarizeSchemaIssues(error, -1)).toThrow(RangeError);
    expect(() => summarizeSchemaIssues(error, 1.5)).toThrow(RangeError);
  });

  it('uses the root path placeholder for an issue about the top-level value itself', () => {
    const error = parseFailure('not even an object');
    const issues = summarizeSchemaIssues(error);
    expect(issues[0]?.path).toBe(ROOT_SCHEMA_ISSUE_PATH);
  });

  it('scrubs a street address that leaks into an issue message via a custom refinement', () => {
    const addressCheckedSchema = z.object({
      matchedAddress: z.string().refine((value) => value.length > 1000, {
        error: (issue) => `unexpected short value: ${issue.input as string}`,
      }),
    });
    const result = addressCheckedSchema.safeParse({
      matchedAddress: '200 W Washington St, Indianapolis, IN 46204',
    });
    if (result.success) {
      throw new Error('test setup expected safeParse to fail');
    }
    const issues = summarizeSchemaIssues(result.error);
    expect(issues[0]?.message).not.toContain('Washington St');
  });

  it('returns frozen output (outer array and each summary object)', () => {
    const error = parseFailure({ members: [{ bioguideId: 1, name: 'ok' }] });
    const issues = summarizeSchemaIssues(error);
    expect(Object.isFrozen(issues)).toBe(true);
    expect(Object.isFrozen(issues[0])).toBe(true);
  });

  it('accepts a bare { issues } object, not only a real ZodError (per SchemaIssueSource)', () => {
    // safeParse's own `error` is the documented SchemaIssueSource shape ({ issues }); build one
    // from a real zod failure so the object satisfies z.core.$ZodIssue without unsafe casts.
    const error = parseFailure({ members: [{ bioguideId: 1, name: 'ok' }] });
    const fakeSource: { readonly issues: typeof error.issues } = { issues: error.issues };
    const issues = summarizeSchemaIssues(fakeSource);
    expect(issues[0]?.path).toBe('members[0].bioguideId');
  });
});

describe('formatSchemaIssuePath', () => {
  it('renders a mixed object/array path like the design example', () => {
    expect(formatSchemaIssuePath(['members', 0, 'bioguideId'])).toBe('members[0].bioguideId');
  });

  it('renders an empty path as the root placeholder', () => {
    expect(formatSchemaIssuePath([])).toBe(ROOT_SCHEMA_ISSUE_PATH);
  });

  it('quotes a non-identifier key such as an XML attribute or text-node name', () => {
    expect(formatSchemaIssuePath(['@_lis_member_id'])).toBe('["@_lis_member_id"]');
    expect(formatSchemaIssuePath(['roll_call_vote', '#text'])).toBe('roll_call_vote["#text"]');
  });

  it('brackets a symbol segment', () => {
    const symbol = Symbol('weird');
    expect(formatSchemaIssuePath([symbol])).toBe(`[${symbol.toString()}]`);
  });
});

describe('formatSchemaIssues', () => {
  it('joins path: message pairs with "; ", matching the design error-message example', () => {
    const rendered = formatSchemaIssues([
      {
        path: 'members[0].bioguideId',
        code: 'invalid_type',
        message: 'Invalid input: expected string, received number',
      },
      {
        path: 'pagination.count',
        code: 'invalid_type',
        message: 'Invalid input: expected number, received string',
      },
    ]);
    expect(rendered).toBe(
      'members[0].bioguideId: Invalid input: expected string, received number; pagination.count: Invalid input: expected number, received string',
    );
  });

  it('renders as an empty string for no issues', () => {
    expect(formatSchemaIssues([])).toBe('');
  });
});
