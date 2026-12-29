/**
 * The FAQ's one sentence about the email digest (M4-01): which one depends on whether the site offers the sign-up.
 * `{{digest-answer}}` becomes the sentence with its source mark, before anything else reads the template, so every
 * check of the kit sees it. Pure.
 */
export const DIGEST_ANSWER_TOKEN = '{{digest-answer}}';

/** The source marks that belong to one state only. `--publish` compares them with the reading. */
export const DIGEST_SOURCE_IDS = { open: 'digest', closed: 'digest-plan' } as const;

const DIGEST_ANSWERS = {
  open: `Readers can ask for an email digest after they look up their legislators.[^${DIGEST_SOURCE_IDS.open}]`,
  closed: `An email digest is planned but is not available yet.[^${DIGEST_SOURCE_IDS.closed}]`,
} as const;

export function fillDigestAnswer(template: string, isDigestSignupOpen: boolean): string {
  return template.replaceAll(
    DIGEST_ANSWER_TOKEN,
    isDigestSignupOpen ? DIGEST_ANSWERS.open : DIGEST_ANSWERS.closed,
  );
}
