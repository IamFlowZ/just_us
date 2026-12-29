/** The confirm mail (M4-01 §7.2). It is true for every state the address can be in. Pure. */
import type { EmailAddress } from '../email-address.js';
import { CONFIRM_LINK_LIFETIME_HOURS } from '../mail-settings.js';
import type { OutgoingMessage } from '../sender/sender.js';

/** Searchable at Postmark, so it names the kind of mail and nothing about the person. */
export const CONFIRM_MESSAGE_TAG = 'confirm';

export interface ConfirmMessageInput {
  readonly to: EmailAddress;
  /** Both URLs hold a token: never log them. */
  readonly confirmUrl: URL;
  readonly unsubscribeUrl: URL;
  /** `https://just-us.fyi`, without a trailing slash. */
  readonly siteOrigin: string;
}

const SUBJECT = 'Confirm your email digest';
const WHY_THIS_MAIL =
  'Someone asked us to send this address an email digest about the legislators for four Indiana districts.';
const HOW_TO_CONFIRM = 'If that was you, open this link and press the button:';
const LINK_LIFETIME = `The link works once, for ${CONFIRM_LINK_LIFETIME_HOURS} hours.`;
const NOT_YOU = 'If it was not you, you can ignore this email. Nothing changes unless you confirm.';
const HOW_TO_STOP = 'To get no more digests from us, open this link:';
const AFTER_A_STOP =
  'If someone enters this address in our form again, we will send one link to confirm, at most once a week.';

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (character) => HTML_ENTITIES[character] ?? character);
}

function htmlLink(url: URL): string {
  const address = escapeHtml(url.href);
  return `<a href="${address}">${address}</a>`;
}

export function buildConfirmMessage({
  to,
  confirmUrl,
  unsubscribeUrl,
  siteOrigin,
}: ConfirmMessageInput): OutgoingMessage {
  const signature = `just us, ${siteOrigin}`;
  const textBody = [
    WHY_THIS_MAIL,
    `${HOW_TO_CONFIRM}\n${confirmUrl.href}`,
    `${LINK_LIFETIME}\n${NOT_YOU}`,
    `${HOW_TO_STOP}\n${unsubscribeUrl.href}\n${AFTER_A_STOP}`,
    signature,
  ].join('\n\n');
  const htmlParagraphs = [
    escapeHtml(WHY_THIS_MAIL),
    `${escapeHtml(HOW_TO_CONFIRM)}<br>${htmlLink(confirmUrl)}`,
    `${escapeHtml(LINK_LIFETIME)}<br>${escapeHtml(NOT_YOU)}`,
    `${escapeHtml(HOW_TO_STOP)}<br>${htmlLink(unsubscribeUrl)}<br>${escapeHtml(AFTER_A_STOP)}`,
    escapeHtml(signature),
  ].map((paragraph) => `<p>${paragraph}</p>`);
  const htmlBody = [
    '<!doctype html>',
    `<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(SUBJECT)}</title></head><body>`,
    ...htmlParagraphs,
    '</body></html>',
  ].join('\n');
  return {
    to,
    subject: SUBJECT,
    textBody: `${textBody}\n`,
    htmlBody,
    stream: 'transactional',
    tag: CONFIRM_MESSAGE_TAG,
    oneClickUnsubscribeUrl: unsubscribeUrl,
  };
}
