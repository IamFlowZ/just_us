import { createLinkToken, createUnsubscribeToken } from '@just-us/mail';
import { expect, it } from 'vitest';
import { confirmLinkUrl, unsubscribeLinkUrl } from './subscribe-paths.js';

it('puts each token in its own path of the site, without a trailing slash', () => {
  const confirmToken = createLinkToken();
  const unsubscribeToken = createUnsubscribeToken();
  expect(confirmLinkUrl('https://site.example.invalid', confirmToken).href).toBe(
    `https://site.example.invalid/subscribe/confirm/${confirmToken.reveal()}`,
  );
  expect(unsubscribeLinkUrl('https://site.example.invalid', unsubscribeToken).href).toBe(
    `https://site.example.invalid/unsubscribe/${unsubscribeToken.reveal()}`,
  );
});
