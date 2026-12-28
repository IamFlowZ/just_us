import { describe, expect, it } from 'vitest';
import { readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import { parsePostmarkWebhook, postmarkErrorSchema } from './postmark-schemas.js';

describe('parsePostmarkWebhook', () => {
  it.each([
    'documentation/webhook-bounce',
    'synthetic/webhook-spam-complaint',
    'documentation/webhook-subscription-change',
  ] as const)('reads %s', (name) => {
    expect(parsePostmarkWebhook(readPostmarkFixture(name)).ok).toBe(true);
  });

  it.each([null, 'text', [], {}, { RecordType: 5 }])('%j is not an event', (json) => {
    expect(parsePostmarkWebhook(json)).toEqual({ ok: false, error: { kind: 'not-an-event' } });
  });

  it.each(['Delivery', 'Open', 'Click', 'Something new'])('%s is not used', (RecordType) => {
    expect(parsePostmarkWebhook({ RecordType })).toEqual({
      ok: false,
      error: { kind: 'unused-event' },
    });
  });

  it('names a known event in an unknown shape, without quoting it', () => {
    const result = parsePostmarkWebhook({
      RecordType: 'Bounce',
      Email: 'resident@example.invalid',
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'unexpected-shape', recordType: 'Bounce' },
    });
  });
});

it('an error body loses its message, which quotes the recipient', () => {
  expect(
    postmarkErrorSchema.parse({ ErrorCode: 406, Message: 'resident@example.invalid' }),
  ).toEqual({ ErrorCode: 406 });
});
