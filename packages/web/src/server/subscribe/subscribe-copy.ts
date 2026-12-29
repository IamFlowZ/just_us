/**
 * Every sentence of the sign-up, confirm and unsubscribe pages, in one file for review (M4-01 §7.2, with
 * the form text of M4-03 §7.3). None of them says whether an address is known to us.
 */
import {
  CONFIRM_LINK_LIFETIME_HOURS,
  EMAIL_ADDRESS_PROBLEMS,
  type EmailAddressProblem,
} from '@just-us/mail';
import { LOOKUP_FORM_COPY } from '../lookup/lookup-copy.js';
import { type InlinePart, link } from '../methodology/methodology-content.js';
import { CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF } from '../methodology/site-operator.js';

const SECONDS_PER_MINUTE = 60;

/** "about a minute" for up to 60 s, otherwise "N minutes". */
function describeWait(retryAfterSeconds: number): string {
  const minutes = Math.ceil(retryAfterSeconds / SECONDS_PER_MINUTE);
  return minutes <= 1 ? 'about a minute' : `${minutes} minutes`;
}

/** One paragraph of text and links. */
export type SubscribeParagraph = readonly InlinePart[];

const CONTACT_LINK = link(CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF);
const LOOK_UP_AGAIN = 'Look up your address';

export const SUBSCRIBE_FORM_COPY = {
  heading: 'Get an email digest',
  body: 'We can email you what these legislators did: their floor votes, and new actions on bills they introduced or signed on to. We send it once a week while the Indiana General Assembly meets, and once a month otherwise. If there is nothing new to list, we send nothing.',
  label: 'Email address',
  hint: 'Enter one email address. We will send it a link to confirm. We store your email address and your districts, not your street address.',
  privacyLink: 'Read what happens to your email address',
  submit: 'Send me the link',
  errorSummaryTitle: LOOKUP_FORM_COPY.errorSummaryTitle,
  errorPrefix: LOOKUP_FORM_COPY.errorPrefix,
  problems: {
    empty: 'Enter your email address.',
    invalid: 'Enter an email address in the form name@example.com.',
    'too-long': 'That email address is too long. Enter a shorter one.',
  } as const satisfies Readonly<Record<EmailAddressProblem, string>>,
} as const;

/** The problems the form can show, in the order the parser names them. */
export const SUBSCRIBE_FORM_PROBLEMS = EMAIL_ADDRESS_PROBLEMS;

export const SUBSCRIBE_COPY = {
  description: 'Sign up for, confirm, or stop the just us email digest.',
  invalidEmailTitle: `${LOOKUP_FORM_COPY.errorPrefix} Check your email address`,
  accepted: {
    title: 'Check your email',
    text: `If that address can get our digest, we sent it a link. Open the link and press the button to confirm. The link works for ${CONFIRM_LINK_LIFETIME_HOURS} hours. If no email comes in a few minutes, check your spam folder.`,
  },
  invalidSelection: {
    title: 'Look up your address again',
    text: 'We could not read which districts you asked about. Look up your street address again, then enter your email address.',
    link: LOOK_UP_AGAIN,
  },
  useTheForm: {
    title: 'Use the sign-up form',
    text: 'To sign up, look up your address and use the form after your list of legislators.',
    link: LOOK_UP_AGAIN,
  },
  rateLimited: {
    title: 'Too many requests',
    text: (retryAfterSeconds: number): string =>
      `This form was sent many times in a short time. Please wait ${describeWait(retryAfterSeconds)} and try again. If you share an internet connection, such as at a library, other people's requests count too.`,
  },
  unavailable: {
    title: 'Sign-up is not working right now',
    text: 'We cannot send a link to confirm right now. Please try again later.',
  },
  failed: {
    title: 'Something went wrong',
    text: 'Something went wrong on our side, and we could not finish your request. The problem has been recorded. Please try again later.',
  },
  confirm: {
    title: 'Confirm your email digest',
    text: 'Press the button to start your email digest.',
    button: 'Start the digest',
  },
  confirmed: {
    title: 'You will get the email digest',
    text: 'We will email you when your legislators have votes or bill actions to list. Every email has a link to stop.',
  },
  linkNotValid: {
    title: 'This link does not work',
    text: `The link may be more than ${CONFIRM_LINK_LIFETIME_HOURS} hours old, or it may have been used already. Look up your street address to ask for a new one.`,
    link: LOOK_UP_AGAIN,
  },
  unsubscribe: {
    title: 'Stop the email digest',
    text: 'Press the button to stop the email digest.',
    button: 'Stop the digest',
  },
  stopped: {
    title: 'You will get no more digests from us',
    text: 'If someone enters this address in our form again, we will send one link to confirm, at most once a week. An email that was already on its way may still arrive.',
  },
  subscriptionNotFound: {
    title: 'This link does not work',
    paragraph: [
      'We could not find this subscription. If you still get email from us, write to ',
      CONTACT_LINK,
      ' and we will stop it.',
    ] satisfies SubscribeParagraph,
  },
  linkMethod: {
    title: 'Use the link in your email',
    text: 'Open the link in your email and press the button on the page.',
  },
  confirmUnavailable: {
    title: 'We could not confirm right now',
    text: 'We could not start your email digest. Please open the link again in a few minutes and press the button.',
  },
  unsubscribeUnavailable: {
    title: 'We could not stop the email right now',
    paragraph: [
      'Please open the link again in a few minutes and press the button. If it still does not work, write to ',
      CONTACT_LINK,
      ' and we will stop the email.',
    ] satisfies SubscribeParagraph,
  },
} as const;
