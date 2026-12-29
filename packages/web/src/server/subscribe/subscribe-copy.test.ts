/** The approved words of the sign-up (M4-01 §7.2; the form's first paragraph is M4-03 §7.3's). */
import { describe, expect, it } from 'vitest';
import {
  BANNED_IDIOMS,
  BRITISH_SPELLINGS,
  JUDGEMENT_WORDS,
  MAX_MEAN_WORDS_PER_SENTENCE,
  meanWordsPerSentence,
  STRICT_JUDGEMENT_WORDS,
  sentencesOverLimit,
} from '../../testing/plain-language.js';
import { type InlinePart, toPlainText } from '../methodology/methodology-content.js';
import { SUBSCRIBE_COPY, SUBSCRIBE_FORM_COPY } from './subscribe-copy.js';

const RETRY_AFTER_SECONDS = 360;

function isParagraph(value: readonly unknown[]): value is readonly InlinePart[] {
  return value.every((part) => typeof part === 'string' || typeof part === 'object');
}

/** Every string of the copy; a paragraph of parts is one string, a function is called once. */
function collectStrings(value: unknown): readonly string[] {
  if (typeof value === 'string') {
    return [value];
  }
  if (typeof value === 'function') {
    return [String(value(RETRY_AFTER_SECONDS))];
  }
  if (Array.isArray(value) && isParagraph(value)) {
    return [
      toPlainText([{ id: 'x', heading: '', blocks: [{ kind: 'paragraph', parts: value }] }]).trim(),
    ];
  }
  return typeof value === 'object' && value !== null
    ? Object.values(value).flatMap(collectStrings)
    : [];
}

const ALL_COPY = [...collectStrings(SUBSCRIBE_FORM_COPY), ...collectStrings(SUBSCRIBE_COPY)];
const ALL_TEXT = ALL_COPY.join('\n');

describe('the sign-up copy', () => {
  it('is plain language', () => {
    expect(ALL_COPY.length).toBeGreaterThan(30);
    expect(sentencesOverLimit(ALL_TEXT)).toEqual([]);
    expect(meanWordsPerSentence(ALL_TEXT)).toBeLessThanOrEqual(MAX_MEAN_WORDS_PER_SENTENCE);
    expect(ALL_TEXT).not.toMatch(BRITISH_SPELLINGS);
    for (const idiom of BANNED_IDIOMS) {
      expect(ALL_TEXT).not.toMatch(idiom);
    }
  });

  it('is neutral', () => {
    expect(ALL_TEXT).not.toMatch(JUDGEMENT_WORDS);
    expect(ALL_TEXT).not.toMatch(STRICT_JUDGEMENT_WORDS);
  });

  it('keeps the approved sentences word for word', () => {
    expect(SUBSCRIBE_FORM_COPY).toMatchObject({
      heading: 'Get an email digest',
      body: 'We can email you what these legislators did: their floor votes, and new actions on bills they introduced or signed on to. We send it once a week while the Indiana General Assembly meets, and once a month otherwise. If there is nothing new to list, we send nothing.',
      label: 'Email address',
      hint: 'Enter one email address. We will send it a link to confirm. We store your email address and your districts, not your street address.',
      privacyLink: 'Read what happens to your email address',
      submit: 'Send me the link',
      problems: {
        empty: 'Enter your email address.',
        invalid: 'Enter an email address in the form name@example.com.',
        'too-long': 'That email address is too long. Enter a shorter one.',
      },
    });
    expect(SUBSCRIBE_COPY.accepted.text).toBe(
      'If that address can get our digest, we sent it a link. Open the link and press the button to confirm. The link works for 24 hours. If no email comes in a few minutes, check your spam folder.',
    );
    expect(SUBSCRIBE_COPY.confirmed.text).toBe(
      'We will email you when your legislators have votes or bill actions to list. Every email has a link to stop.',
    );
    expect(SUBSCRIBE_COPY.stopped.title).toBe('You will get no more digests from us');
    expect(SUBSCRIBE_COPY.stopped.text).toBe(
      'If someone enters this address in our form again, we will send one link to confirm, at most once a week. An email that was already on its way may still arrive.',
    );
    expect(SUBSCRIBE_COPY.useTheForm.text).toBe(
      'To sign up, look up your address and use the form after your list of legislators.',
    );
    expect(SUBSCRIBE_COPY.linkNotValid.text).toBe(
      'The link may be more than 24 hours old, or it may have been used already. Look up your street address to ask for a new one.',
    );
  });

  it('says how long to wait', () => {
    expect(SUBSCRIBE_COPY.rateLimited.text(1)).toContain('wait about a minute and');
    expect(SUBSCRIBE_COPY.rateLimited.text(360)).toContain('wait 6 minutes and');
  });
});
