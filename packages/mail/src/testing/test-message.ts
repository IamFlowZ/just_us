import { type EmailAddress, parseEmailAddress } from '../email-address.js';
import type { OutgoingMessage } from '../sender/sender.js';

/** An address no mail can reach (.invalid never resolves). */
export function testEmailAddress(raw = 'resident@example.invalid'): EmailAddress {
  const parsed = parseEmailAddress(raw);
  if (!parsed.ok) {
    throw new Error(`testEmailAddress: ${parsed.error}`);
  }
  return parsed.value;
}

export function buildTestMessage(overrides: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    to: testEmailAddress(),
    subject: 'Test subject',
    textBody: 'Test text',
    htmlBody: '<p>Test text</p>',
    stream: 'transactional',
    tag: 'contract-test',
    oneClickUnsubscribeUrl: null,
    ...overrides,
  };
}
