/** `@just-us/mail/testing`: a sender that sends nothing, a fake Postmark, and the shared contract. */
export {
  createFakePostmarkApi,
  type FakePostmarkApi,
  type FakePostmarkState,
} from './fake-postmark-api.js';
export { createFakeSender, type FakeSender } from './fake-sender.js';
export { type PostmarkFixtureName, readPostmarkFixture } from './read-postmark-fixture.js';
export {
  SENDER_CONTRACT_SCENARIOS,
  type SenderContractScenario,
  senderContractSuite,
} from './sender-contract-suite.js';
export { buildTestMessage, testEmailAddress } from './test-message.js';
