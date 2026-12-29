/**
 * Pure: an outcome → status, headers and view. Every response is `no-store` and `noindex`. The three
 * outcomes that depend on what we know about an address share one plan, so they are the same bytes.
 */
import type { EmailAddressProblem } from '@just-us/mail';
import { assertNever } from '@just-us/shared';
import { LOOKUP_FORM_PATH } from '../lookup/lookup-paths.js';
import { SUBSCRIBE_COPY, SUBSCRIBE_FORM_COPY, type SubscribeParagraph } from './subscribe-copy.js';
import type { LinkAction, LinkOutcome, SubscribeOutcome } from './subscribe-outcome.js';

export type SubscribePageView =
  | {
      readonly kind: 'message';
      readonly title: string;
      readonly paragraphs: readonly SubscribeParagraph[];
      /** The next step, when it is a page of ours. */
      readonly nextStep: { readonly text: string; readonly href: typeof LOOKUP_FORM_PATH } | null;
    }
  | {
      readonly kind: 'button';
      readonly title: string;
      readonly text: string;
      readonly buttonLabel: string;
    }
  | {
      readonly kind: 'form';
      readonly title: string;
      readonly problem: EmailAddressProblem;
      readonly selectionValue: string;
    };

export type SubscribePageStatus = 200 | 400 | 404 | 405 | 410 | 413 | 415 | 422 | 429 | 500 | 503;

export type SubscribePagePlan = {
  readonly kind: 'page';
  readonly status: SubscribePageStatus;
  readonly headers: Readonly<Record<string, string>>;
  readonly view: SubscribePageView;
};
/** Sign-up is closed: the page of an address that does not exist. */
export type NotFoundPlan = {
  readonly kind: 'not-found';
  readonly status: 404;
  readonly headers: Readonly<Record<string, string>>;
};
export type SubscribeResponsePlan =
  | NotFoundPlan
  | { readonly kind: 'redirect'; readonly status: 303; readonly location: typeof LOOKUP_FORM_PATH }
  | SubscribePagePlan;

const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } as const;
const LINK_PAGE_METHODS = 'GET, HEAD, POST';

function page(
  status: SubscribePageStatus,
  view: SubscribePageView,
  extraHeaders: Readonly<Record<string, string>> = {},
): SubscribePagePlan {
  return { kind: 'page', status, headers: { ...PAGE_HEADERS, ...extraHeaders }, view };
}

interface MessageCopy {
  readonly title: string;
  readonly text?: string;
  readonly paragraph?: SubscribeParagraph;
  /** The text of a link to the address form. */
  readonly link?: string;
}

function message(copy: MessageCopy): SubscribePageView {
  return {
    kind: 'message',
    title: copy.title,
    paragraphs: [
      ...(copy.text === undefined ? [] : [[copy.text]]),
      ...(copy.paragraph === undefined ? [] : [copy.paragraph]),
    ],
    nextStep: copy.link === undefined ? null : { text: copy.link, href: LOOKUP_FORM_PATH },
  };
}

/** The page's h1: the title without the "Error:" that only the document title carries. */
export function subscribeHeadingOf(view: SubscribePageView): string {
  const prefix = `${SUBSCRIBE_FORM_COPY.errorPrefix} `;
  return view.title.startsWith(prefix) ? view.title.slice(prefix.length) : view.title;
}

const ACCEPTED_PLAN = page(200, message(SUBSCRIBE_COPY.accepted));

export function planSubscribeResponse(outcome: SubscribeOutcome): SubscribeResponsePlan {
  switch (outcome.kind) {
    case 'signup-closed':
      return { kind: 'not-found', status: 404, headers: PAGE_HEADERS };
    case 'method-redirect':
    case 'query-rejected':
      return { kind: 'redirect', status: 303, location: LOOKUP_FORM_PATH };
    case 'accepted':
    case 'complained':
    case 'recipient-capped':
      return ACCEPTED_PLAN;
    case 'invalid-email':
      return page(422, {
        kind: 'form',
        title: SUBSCRIBE_COPY.invalidEmailTitle,
        problem: outcome.reason,
        selectionValue: outcome.selectionValue,
      });
    case 'invalid-selection':
      return page(400, message(SUBSCRIBE_COPY.invalidSelection));
    case 'malformed-form':
      return page(422, message(SUBSCRIBE_COPY.invalidSelection));
    case 'method-not-allowed':
      return page(405, message(SUBSCRIBE_COPY.useTheForm), { Allow: 'POST' });
    case 'unsupported-content-type':
      return page(415, message(SUBSCRIBE_COPY.useTheForm));
    case 'body-too-large':
      return page(413, message(SUBSCRIBE_COPY.useTheForm));
    case 'rate-limited': {
      const { title, text } = SUBSCRIBE_COPY.rateLimited;
      return page(429, message({ title, text: text(outcome.retryAfterSeconds) }), {
        'Retry-After': String(outcome.retryAfterSeconds),
      });
    }
    case 'service-capped':
    case 'mail-off':
    case 'unavailable':
      return page(503, message(SUBSCRIBE_COPY.unavailable));
    case 'failed':
      return page(500, message(SUBSCRIBE_COPY.failed));
    default:
      return assertNever(outcome, 'Unhandled subscribe outcome');
  }
}

const BUTTON_COPY = {
  confirm: SUBSCRIBE_COPY.confirm,
  unsubscribe: SUBSCRIBE_COPY.unsubscribe,
} as const satisfies Readonly<Record<LinkAction, unknown>>;

const UNAVAILABLE_COPY: Readonly<Record<LinkAction, MessageCopy>> = {
  confirm: SUBSCRIBE_COPY.confirmUnavailable,
  unsubscribe: SUBSCRIBE_COPY.unsubscribeUnavailable,
};

export function planLinkResponse(action: LinkAction, outcome: LinkOutcome): SubscribePagePlan {
  switch (outcome.kind) {
    case 'button': {
      const { title, text, button } = BUTTON_COPY[action];
      return page(200, { kind: 'button', title, text, buttonLabel: button });
    }
    case 'method-not-allowed':
      return page(405, message(SUBSCRIBE_COPY.linkMethod), { Allow: LINK_PAGE_METHODS });
    case 'confirmed':
    case 'already-confirmed':
      return page(200, message(SUBSCRIBE_COPY.confirmed));
    case 'link-not-valid':
      return page(410, message(SUBSCRIBE_COPY.linkNotValid));
    case 'unsubscribed':
    case 'already-stopped':
      return page(200, message(SUBSCRIBE_COPY.stopped));
    case 'not-found':
      return page(404, message(SUBSCRIBE_COPY.subscriptionNotFound));
    case 'mail-off':
    case 'unavailable':
      return page(503, message(UNAVAILABLE_COPY[action]));
    case 'failed':
      return page(500, message(UNAVAILABLE_COPY[action]));
    default:
      return assertNever(outcome, 'Unhandled link outcome');
  }
}
