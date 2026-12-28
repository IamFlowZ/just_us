/** What every Sender must do; run by the fake's and the Postmark sender's own test files (M4-02 AC 1). */
import { describe, expect, it } from 'vitest';
import { MailMessageInvalidError } from '../errors.js';
import type { Sender, SendFailure } from '../sender/sender.js';
import { buildTestMessage } from './test-message.js';

export const SENDER_CONTRACT_SCENARIOS = {
  accepted: null,
  'recipient-suppressed': { kind: 'recipient-suppressed' },
  'message-rejected': { kind: 'message-rejected', providerCode: 300 },
  'account-problem': { kind: 'account-problem', providerCode: 10 },
  'not-accepted': { kind: 'not-accepted', reason: 'throttled' },
  ambiguous: { kind: 'ambiguous', reason: 'server-error' },
} as const satisfies Readonly<Record<string, SendFailure | null>>;
export type SenderContractScenario = keyof typeof SENDER_CONTRACT_SCENARIOS;

export interface SenderContractHarness {
  readonly sender: Sender;
  /** How many requests or messages went out so far. */
  readonly attemptCount: () => number;
}

/** Registers the contract. `createHarness` builds a sender whose provider answers as the scenario says. */
export function senderContractSuite(
  name: string,
  createHarness: (scenario: SenderContractScenario) => SenderContractHarness,
): void {
  const scenarios = Object.entries(SENDER_CONTRACT_SCENARIOS) as readonly (readonly [
    SenderContractScenario,
    SendFailure | null,
  ])[];
  describe(`sender contract: ${name}`, () => {
    it.each(scenarios)('%s: one attempt and the agreed result', async (scenario, failure) => {
      const { sender, attemptCount } = createHarness(scenario);
      const result = await sender.send(buildTestMessage());
      expect(attemptCount()).toBe(1);
      if (failure !== null) {
        expect(result).toEqual({ ok: false, error: failure });
        return;
      }
      if (!result.ok) {
        throw new Error(`expected a receipt, got ${result.error.kind}`);
      }
      expect(result.value.providerMessageId).not.toBe('');
      expect(Number.isNaN(result.value.acceptedAt.getTime())).toBe(false);
    });

    it('takes our unsubscribe URL on the transactional stream and no URL on broadcast', async () => {
      const url = new URL('https://example.invalid/unsubscribe/token');
      const transactional = createHarness('accepted');
      const broadcast = createHarness('accepted');
      await expect(
        transactional.sender.send(buildTestMessage({ oneClickUnsubscribeUrl: url })),
      ).resolves.toMatchObject({ ok: true });
      await expect(
        broadcast.sender.send(buildTestMessage({ stream: 'broadcast' })),
      ).resolves.toMatchObject({ ok: true });
    });

    it.each([
      [
        'our unsubscribe URL on broadcast',
        {
          stream: 'broadcast',
          oneClickUnsubscribeUrl: new URL('https://example.invalid/unsubscribe/token'),
        },
      ],
      ['an empty subject', { subject: ' ' }],
      ['an empty text body', { textBody: '' }],
      ['an empty HTML body', { htmlBody: '' }],
      ['an empty tag', { tag: '' }],
    ] as const)('throws on %s, and nothing leaves', async (_case, overrides) => {
      const { sender, attemptCount } = createHarness('accepted');
      await expect(sender.send(buildTestMessage(overrides))).rejects.toBeInstanceOf(
        MailMessageInvalidError,
      );
      expect(attemptCount()).toBe(0);
    });
  });
}
