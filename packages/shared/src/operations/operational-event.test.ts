import { describe, expect, it } from 'vitest';
import { STATEHOUSE_ADDRESS } from '../http/testing/research-samples.js';
import { REDACTED_ADDRESS_PLACEHOLDER } from '../logging/redaction.js';
import {
  createOperationalEvent,
  OPERATIONAL_EVENT_KIND_PATTERN,
  type OperationalEventInput,
} from './operational-event.js';

const AT = Date.parse('2026-10-03T12:00:00.000Z');

const VALID: OperationalEventInput = {
  kind: 'menu-lost-votes',
  severity: 'warning',
  source: 'senate.gov',
  subject: 'menu 119-2',
  summary: 'Senate menu 119-2 refused (empty-menu)',
  context: { scope: 'senate:votes:119-2', storedLiveVotes: 412, vanished: [1, 2] },
};

function problemsOf(input: OperationalEventInput, at = AT): string {
  try {
    createOperationalEvent(input, at);
  } catch (error) {
    expect(error).toBeInstanceOf(RangeError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('expected a RangeError');
}

describe('createOperationalEvent', () => {
  it('stamps the instant and keeps the fields', () => {
    expect(createOperationalEvent(VALID, AT)).toEqual({
      kind: 'menu-lost-votes',
      severity: 'warning',
      occurredAt: '2026-10-03T12:00:00.000Z',
      source: 'senate.gov',
      subject: 'menu 119-2',
      summary: 'Senate menu 119-2 refused (empty-menu)',
      context: { scope: 'senate:votes:119-2', storedLiveVotes: 412, vanished: [1, 2] },
    });
    expect(createOperationalEvent({ ...VALID, context: undefined }, AT).context).toEqual({});
  });

  it.each(['menu-lost-votes', 'watermark-hold-expired', 'a', 'x2-y'])(
    'accepts the kind %s',
    (kind) => {
      expect(OPERATIONAL_EVENT_KIND_PATTERN.test(kind)).toBe(true);
      expect(() => createOperationalEvent({ ...VALID, kind }, AT)).not.toThrow();
    },
  );

  it.each(['Menu', 'menu_lost', '-x', 'x-', 'x--y', '', '1x'])('rejects the kind %j', (kind) => {
    expect(problemsOf({ ...VALID, kind })).toContain('kind must be kebab-case');
  });

  it('names each invalid field', () => {
    const bad = { ...VALID, severity: 'urgent' } as unknown as OperationalEventInput;
    expect(problemsOf(bad)).toContain('severity must be one of warning, critical');
    expect(problemsOf({ ...VALID, source: ' ' })).toContain('source must be a non-empty string');
    expect(problemsOf({ ...VALID, subject: '' })).toContain('subject must be a non-empty string');
    expect(problemsOf({ ...VALID, summary: '' })).toContain('summary must be a non-empty string');
    expect(problemsOf(VALID, Number.NaN)).toContain('occurredAt must be a finite epoch ms');
    const arrayContext = { ...VALID, context: [] } as unknown as OperationalEventInput;
    expect(problemsOf(arrayContext)).toContain('context must be a plain object');
  });

  it('names every problem at once', () => {
    const message = problemsOf({ ...VALID, kind: 'Bad', source: '', summary: '' });
    expect(message).toContain('kind');
    expect(message).toContain('source');
    expect(message).toContain('summary');
  });

  it('rejects context values that are not plain data', () => {
    const message = problemsOf({
      ...VALID,
      context: { since: new Date(AT), nested: { ratio: Number.POSITIVE_INFINITY } },
    });
    expect(message).toContain('context.since must be plain data, not a Date');
    expect(message).toContain('context.nested.ratio must be a finite number');
  });

  it('scrubs addresses from the text and redacts the context', () => {
    const event = createOperationalEvent(
      {
        ...VALID,
        summary: `lookup for ${STATEHOUSE_ADDRESS} failed`,
        context: {
          scope: 's',
          address: STATEHOUSE_ADDRESS,
          zip: '46204',
          note: STATEHOUSE_ADDRESS,
        },
      },
      AT,
    );
    expect(event.summary).toBe(`lookup for ${REDACTED_ADDRESS_PLACEHOLDER} failed`);
    expect(event.context).not.toHaveProperty('address');
    expect(event.context).not.toHaveProperty('zip');
    expect(JSON.stringify(event)).not.toContain('Washington');
  });

  it('is deep-frozen and does not freeze the caller context', () => {
    const context = { scope: 's', list: [{ n: 1 }] };
    const event = createOperationalEvent({ ...VALID, context }, AT);
    expect(Object.isFrozen(event)).toBe(true);
    expect(Object.isFrozen(event.context)).toBe(true);
    expect(Object.isFrozen(event.context['list'])).toBe(true);
    expect(Object.isFrozen(context)).toBe(false);
  });
});
