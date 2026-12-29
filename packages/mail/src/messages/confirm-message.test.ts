import { describe, expect, it } from 'vitest';
import { createPostmarkSender } from '../postmark/postmark-sender.js';
import { readPostmarkFixture } from '../testing/read-postmark-fixture.js';
import { scriptPostmark } from '../testing/scripted-postmark-http.js';
import { testEmailAddress } from '../testing/test-message.js';
import { buildConfirmMessage } from './confirm-message.js';

const CONFIRM_URL = 'https://site.example.invalid/subscribe/confirm/confirm-token';
const UNSUBSCRIBE_URL = 'https://site.example.invalid/unsubscribe/stop-token';
const message = buildConfirmMessage({
  to: testEmailAddress(),
  confirmUrl: new URL(CONFIRM_URL),
  unsubscribeUrl: new URL(UNSUBSCRIBE_URL),
  siteOrigin: 'https://site.example.invalid',
});

/** The words a reader of the HTML part sees. */
function htmlWords(html: string): string {
  return html
    .replace(/<title>.*?<\/title>/, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('buildConfirmMessage', () => {
  it('is the approved text', () => {
    expect(message.subject).toBe('Confirm your email digest');
    expect(
      message.textBody,
    ).toBe(`Someone asked us to send this address an email digest about the legislators for four Indiana districts.

If that was you, open this link and press the button:
${CONFIRM_URL}

The link works once, for 24 hours.
If it was not you, you can ignore this email. Nothing changes unless you confirm.

To get no more digests from us, open this link:
${UNSUBSCRIBE_URL}
If someone enters this address in our form again, we will send one link to confirm, at most once a week.

just us, https://site.example.invalid
`);
  });

  it('has the same words in HTML, two links, and no image or other remote content', () => {
    expect(htmlWords(message.htmlBody)).toBe(message.textBody.replace(/\s+/g, ' ').trim());
    expect([...message.htmlBody.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      CONFIRM_URL,
      UNSUBSCRIBE_URL,
    ]);
    expect(message.htmlBody).not.toMatch(/<img|<script|<style|<link|src=/i);
  });

  it('escapes what a URL can carry', () => {
    const { htmlBody } = buildConfirmMessage({
      to: testEmailAddress(),
      confirmUrl: new URL('https://site.example.invalid/?a=1&b=2'),
      unsubscribeUrl: new URL(UNSUBSCRIBE_URL),
      siteOrigin: 'https://site.example.invalid',
    });
    expect(htmlBody).toContain('?a=1&amp;b=2');
  });

  it('leaves as a transactional mail with both one-click headers, and no address in the tag', async () => {
    const { api, requests } = scriptPostmark([
      { status: 200, body: readPostmarkFixture('documentation/send-200') },
    ]);
    expect(await createPostmarkSender(api).send(message)).toMatchObject({ ok: true });
    expect(requests.map(({ body }) => body)).toMatchObject([
      {
        MessageStream: 'outbound',
        Tag: 'confirm',
        Headers: [
          { Name: 'List-Unsubscribe', Value: `<${UNSUBSCRIBE_URL}>` },
          { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
        ],
      },
    ]);
  });
});
