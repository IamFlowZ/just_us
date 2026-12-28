import { expect, it } from 'vitest';
import { createFakeSender } from './fake-sender.js';
import { SENDER_CONTRACT_SCENARIOS, senderContractSuite } from './sender-contract-suite.js';
import { buildTestMessage } from './test-message.js';

senderContractSuite('FakeSender', (scenario) => {
  const sender = createFakeSender({ failWith: () => SENDER_CONTRACT_SCENARIOS[scenario] });
  return { sender, attemptCount: () => sender.attempted.length };
});

it('keeps accepted messages apart from refused ones', async () => {
  const sender = createFakeSender({
    failWith: (message) => (message.tag === 'refuse' ? { kind: 'recipient-suppressed' } : null),
  });
  await sender.send(buildTestMessage({ tag: 'refuse' }));
  await sender.send(buildTestMessage({ tag: 'take' }));
  expect(sender.attempted.map(({ tag }) => tag)).toEqual(['refuse', 'take']);
  expect(sender.accepted.map(({ tag }) => tag)).toEqual(['take']);
});
