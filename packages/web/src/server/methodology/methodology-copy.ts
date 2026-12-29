/**
 * The methodology page's copy (M2-03 §3.4) as data. Plain language (grade-8 target: short sentences,
 * one idea each), neutral (describe, never judge), and every claim rests on a verified fact of the
 * design (§0, V1–V24). The nine facts only Dakota could supply were filled on 2026-12-21 (design
 * "Amendments at fill"); the operator facts live in site-operator.ts.
 *
 * Pinned by methodology-copy.test.ts: sentence length, a banned-word scan, the privacy claims, link
 * shapes, and the repository sentence.
 */
import type { LookupLogKey } from '../lookup/lookup-log.js';
import { CONTRIBUTOR_LICENSE_AGREEMENT_PATH, TRADEMARK_POLICY_PATH } from '../site-routes.js';
import type { SubscribeLogKey } from '../subscribe/subscribe-log.js';
import {
  type ContentBlock,
  link,
  list,
  type MethodologySection,
  paragraph,
} from './methodology-content.js';
import {
  CORRECTIONS_EMAIL_ADDRESS,
  CORRECTIONS_EMAIL_HREF,
  CORRECTIONS_REPLY_AIM,
  OPERATOR_NAME,
} from './site-operator.js';

/** The AGPL's text, linked from this page and the trademark policy. */
export const AGPL_URL = 'https://www.gnu.org/licenses/agpl-3.0.html' as const;

/** A public repository's address: an https URL only (never a site path or mailto). */
export type RepositoryUrl = `https://${string}`;

/**
 * The public URL of the code repository (public since 2026-12-28), or null if it is ever withdrawn.
 * While it is set, the open-source section says anyone may read the code and links it; with null it
 * says the code is not published yet. The marketing kit's FAQ states the same URL, and its tests
 * compare the two.
 */
export const REPOSITORY_URL: RepositoryUrl | null = 'https://github.com/IamFlowZ/just_us';

/** What anyone may do with the code, as a present fact once it is published. */
export const REPOSITORY_RIGHTS_SENTENCE = 'Anyone may read it, copy it, and run their own version.';

/** The same rights while the code is unpublished: a condition, not a present fact (review M1). */
export const REPOSITORY_RIGHTS_ONCE_PUBLISHED_SENTENCE =
  'Once it is published, anyone may read it, copy it, and run their own version.';

/** The repository sentence while REPOSITORY_URL is null. */
export const REPOSITORY_NOT_PUBLISHED_SENTENCE =
  'The code is not published yet. A link will appear here when it is.';

/** The open-source section's repository paragraph for a repository URL, or for none yet. Pure. */
export function repositoryParagraph(repositoryUrl: RepositoryUrl | null): ContentBlock {
  return repositoryUrl === null
    ? paragraph(`${REPOSITORY_RIGHTS_ONCE_PUBLISHED_SENTENCE} ${REPOSITORY_NOT_PUBLISHED_SENTENCE}`)
    : paragraph(
        `${REPOSITORY_RIGHTS_SENTENCE} The code is at `,
        link(repositoryUrl, repositoryUrl),
        '.',
      );
}

export const METHODOLOGY_PAGE_TITLE = 'How this site works';
export const METHODOLOGY_DESCRIPTION =
  'Where our facts come from, how often they update, what happens to an address you enter, and how to report an error.';
export const METHODOLOGY_NAV_LABEL = 'Sections on this page';
export const METHODOLOGY_INTRO =
  'This page explains what this site shows, where the facts come from, and what we do with an address you enter.';

/** The footer's link text to this page (every page, site-footer.astro). */
export const METHODOLOGY_FOOTER_LINK_TEXT = 'Read how this site works';

/**
 * The cookie claim. Only true while nothing sets a cookie: lookup-response.test.ts (every response
 * plan) and lookup-route.integration.test.ts (every built page and every response of the built
 * server) pin it (T9, design V13). Remove this sentence if either test has to change.
 */
export const NO_COOKIES_SENTENCE =
  'The site uses no cookies, no ads, no outside scripts or fonts, and no third-party analytics.';

/**
 * What the access log and `page_views_daily` hold (M2-25): counts by day, page and referring website.
 * Pinned to deploy/caddy/Caddyfile by methodology-claims.adversarial.test.ts. "Viewed", never
 * "visitors": bots cannot be told apart.
 */
export const PAGE_COUNT_SENTENCES =
  'Our web server counts how many times each page is viewed, by day. It does not keep IP addresses, device details or which pages one person viewed. It also counts which websites send people here, when a browser shares that.';

/** The no-accounts claim (T4) while readers can sign up for the email digest (M4-01 §7.3). */
export const NO_ACCOUNTS_SENTENCE =
  'There are no accounts. We do not ask for your name. We ask for your email address only if you want our email digest.';

/** The same claim while sign-up is closed (DIGEST_SIGNUP_OPEN, digest-signup-switch.ts). */
export const NO_SIGNUP_YET_SENTENCES =
  'There are no accounts. We do not ask for your name or your email address. An email digest is planned but is not available yet.';

/** How long Postmark keeps a message and its events, by default and for us (M4-02 research §2). */
export const POSTMARK_RETENTION_DAYS = 45;

/** How long after a deletion the last backup that holds the address is gone (M4-01 §4.6). */
export const BACKUP_DELETION_WEEKS_WORD = 'ten';

/**
 * What the lookup's request log line records, in the words the privacy section uses, one phrase per
 * key of LOOKUP_LOG_KEYS (lookup-log.ts). `satisfies Record<LookupLogKey, …>` makes a new log key a
 * compile error until it is described here, and methodology-copy.test.ts fails until every phrase
 * appears in the privacy section, so the copy cannot drift from what is logged (M2-03 review D1).
 */
export const LOOKUP_LOG_DISCLOSURE = {
  districtCodes: 'which districts the lookup found',
  seat: 'which districts the lookup found',
  outcome: 'whether it worked',
  httpStatus: 'whether it worked',
  err: 'whether it worked',
  benchmark: "which of the Census Bureau's lists matched",
  benchmarksTried: "which of the Census Bureau's lists matched",
  matchCount: 'how many matches and lawmakers it found',
  legislatorCount: 'how many matches and lawmakers it found',
  rosterComplete: 'how many matches and lawmakers it found',
  durationMs: 'how long it took',
} as const satisfies Readonly<Record<LookupLogKey, string>>;

/**
 * The fields pino adds to every line (time, hostname, pid), in the privacy section's words. The
 * lookup line carries them besides LOOKUP_LOG_KEYS; methodology-copy.test.ts pins each phrase.
 */
export const LOG_ENVELOPE_DISCLOSURE = {
  time: 'when it happened',
  hostname: 'which server wrote it',
  pid: 'which server wrote it',
} as const;

/**
 * What the sign-up's log line records, in the words of the email-digest section, one phrase per key of
 * SUBSCRIBE_LOG_KEYS; as {@link LOOKUP_LOG_DISCLOSURE}, a new key does not compile until it has one.
 */
export const SUBSCRIBE_LOG_DISCLOSURE = {
  action: 'what happened',
  outcome: 'whether it worked',
  delivery: 'whether it worked',
  httpStatus: 'whether it worked',
  errorName: 'whether it worked',
  errorCode: 'whether it worked',
  durationMs: 'when',
} as const satisfies Readonly<Record<SubscribeLogKey, string>>;

/**
 * The page's sections. While sign-up is closed there is no section about email addresses, and the privacy section
 * says the digest is not available yet. Pure.
 */
export function methodologySections(isSignupOpen: boolean): readonly MethodologySection[] {
  return listSections(isSignupOpen ? NO_ACCOUNTS_SENTENCE : NO_SIGNUP_YET_SENTENCES).filter(
    ({ id }) => isSignupOpen || id !== 'email-digest',
  );
}

const listSections = (accountsStatement: string): readonly MethodologySection[] => [
  {
    id: 'what-this-site-shows',
    heading: 'What this site shows',
    blocks: [
      paragraph(
        "This site shows what Indiana's lawmakers have done. It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber.",
      ),
      paragraph(
        "It covers the 150 members of the Indiana General Assembly (100 in the House and 50 in the Senate). It also covers Indiana's 11 members of Congress (9 in the U.S. House and 2 in the U.S. Senate).",
      ),
      paragraph(
        'When you enter an address, we find your five lawmakers. They are your U.S. Representative, your two U.S. Senators, your Indiana State Senator, and your Indiana State Representative.',
      ),
      paragraph('This is not a government website. Every fact on it comes from a public source:'),
      list(
        [
          link('Congress.gov', 'https://www.congress.gov/'),
          ', run by the Library of Congress: federal bills and who introduced them or signed on. It also gives the actions taken on each bill, official summaries, links to bill text, and U.S. House votes.',
        ],
        [link("The U.S. Senate's website", 'https://www.senate.gov/'), ': U.S. Senate votes.'],
        [
          link('Open States', 'https://openstates.org/'),
          ': Indiana lawmakers, bills, authors and sponsors, actions, links to bill text, official digests, and floor votes. Open States collects these from the ',
          link("Indiana General Assembly's website", 'https://iga.in.gov/'),
          '.',
        ],
        [
          link("The U.S. Census Bureau's Geocoder", 'https://geocoding.geo.census.gov/'),
          ': it turns an address into district numbers.',
        ],
      ),
      paragraph(
        'Each bill and vote page links to the official record it came from. If our page and the official record disagree, the official record is correct.',
      ),
      paragraph(
        'We do not show committee votes or voice votes. Voice votes do not record how each member voted.',
      ),
    ],
  },
  {
    id: 'summaries',
    heading: 'Summaries are official text only',
    blocks: [
      paragraph(
        'Every bill summary on this site was written by a government office. We show it word for word, with its paragraphs and lists. We do not write, shorten, or rewrite summaries, and no software writes them.',
      ),
      paragraph(
        'Federal bill summaries come from the Congressional Research Service, part of the Library of Congress. Indiana bill digests come from the Legislative Services Agency, which works for the Indiana General Assembly.',
      ),
      paragraph(
        'Each summary names the office that wrote it and the version of the bill it describes. A bill changes as it moves, so we show the summary of the most recent version that has one.',
      ),
      paragraph(
        "Some bills have no official summary yet. The Congressional Research Service can take weeks or months to write one. The Legislative Services Agency usually writes a digest when a bill is printed. Until a summary exists, the bill's page says so and links to the bill's text. We do not fill the gap with our own words.",
      ),
      paragraph(
        'Some Indiana bills are placeholders with no content yet, called vehicle bills. They have no digest.',
      ),
    ],
  },
  {
    id: 'updates',
    heading: 'How often the data updates',
    blocks: [
      paragraph(
        'We check Congress.gov and the U.S. Senate about once an hour. We check Open States once a day, and we re-check all Indiana bills once a week. The site is rebuilt after each check that finds something new, and at least once a day.',
      ),
      paragraph(
        'The "Data last updated" line at the bottom of each page is when our most recent check finished. It covers all our sources together. If one source is behind the others, that date does not show it.',
      ),
      paragraph('Some facts can take longer to appear:'),
      list(
        [
          'Indiana floor votes. Open States reads them from files the Indiana General Assembly posts. A vote can take a few days to appear here, and sometimes up to a week.',
        ],
        ['U.S. Senate votes appear after the Senate posts its record of the vote.'],
        [
          'Some details load in a second step. A new bill can appear before its sponsors do. Until they load, the page says "Sponsor details not loaded yet."',
        ],
      ),
    ],
  },
  {
    id: 'privacy',
    heading: 'What happens to a street address you enter',
    blocks: [
      paragraph(
        "Our server sends your street address to one place: the U.S. Census Bureau's Geocoder. Your browser does not contact the Census Bureau. The Census Bureau sends back your district numbers, and we use them to find your lawmakers.",
      ),
      paragraph(
        "We never store your street address or write it in a log. The address travels inside the form, never in the page's web address. The results page is not stored by your browser's cache or by search engines.",
      ),
      paragraph(
        `Our server writes a log line for each lookup, so we can fix problems. It records ${LOG_ENVELOPE_DISCLOSURE.time}, ${LOG_ENVELOPE_DISCLOSURE.hostname}, ${LOOKUP_LOG_DISCLOSURE.districtCodes}, and ${LOOKUP_LOG_DISCLOSURE.outcome}. It also records ${LOOKUP_LOG_DISCLOSURE.benchmark}, ${LOOKUP_LOG_DISCLOSURE.matchCount}, and ${LOOKUP_LOG_DISCLOSURE.durationMs}. It never records your address, your IP address, or anything else about you. If a call to the Census Bureau fails and is retried, the server also writes a line about it. That line names the Census service it called, without your address.`,
      ),
      paragraph(
        "We do not save your IP address. To stop one computer from sending too many lookups, our server keeps a short count in its memory. The count is labeled with a scrambled code, not your address or your IP address. Ten minutes after your last lookup, the count no longer applies. It is removed at the next lookup by anyone, or when the server restarts. It never leaves the server's memory.",
      ),
      paragraph(PAGE_COUNT_SENTENCES),
      paragraph(accountsStatement),
      paragraph(`${NO_COOKIES_SENTENCE} Every page works without JavaScript.`),
    ],
  },
  {
    id: 'email-digest',
    heading: 'What happens to your email address',
    blocks: [
      paragraph(
        'After you look up your lawmakers, you can ask for an email digest about them. We then store your email address and the four districts your lawmakers represent.',
      ),
      paragraph(
        'We also store the dates you asked, confirmed, and stopped, and a record of each email we sent you. We do not store your name, your street address, or your ZIP code with them.',
      ),
      paragraph(
        'First we send one email with a link to confirm. If you do not confirm, we delete your email address about a week later.',
      ),
      paragraph(
        `A company called Postmark delivers our email. It receives your email address and a copy of each email, and it keeps them for ${POSTMARK_RETENTION_DAYS} days. It keeps a longer list of addresses that bounced, reported spam, or stopped our email through its link. We do not sell your email address. We share it with no one but Postmark.`,
      ),
      paragraph('We do not track whether you open an email or click a link in it.'),
      paragraph(
        'Every email has a link to stop. You do not need to log in. We stop at once, and we keep your address marked as stopped. If an email to you bounces or is reported as spam, we keep your address so that we do not write to it again.',
      ),
      paragraph(
        'To have your email address deleted, write to ',
        link(CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF),
        `. We aim to delete it ${CORRECTIONS_REPLY_AIM}. Copies in our backups are gone about ${BACKUP_DELETION_WEEKS_WORD} weeks after that.`,
      ),
      paragraph(
        `Our server writes a log line when you sign up, confirm, or stop. It records ${SUBSCRIBE_LOG_DISCLOSURE.action}, ${SUBSCRIBE_LOG_DISCLOSURE.outcome}, and ${SUBSCRIBE_LOG_DISCLOSURE.durationMs}. It never records your email address.`,
      ),
    ],
  },
  {
    id: 'accuracy',
    heading: 'Accuracy and how to report an error',
    blocks: [
      paragraph(
        'We copy facts from our sources. We do not change them. Some limits to know about:',
      ),
      list(
        [
          "On U.S. House and Senate vote pages, we list only Indiana's members. The totals count the whole chamber.",
        ],
        [
          'On federal bill pages, we list only the sponsors from Indiana. We include a federal bill when an Indiana member introduced it or signed on to it, or when it came up in a recorded vote.',
        ],
        [
          '"In this seat since" is the earliest date our records show a lawmaker in that seat without a break. For Indiana lawmakers, it is the date Open States lists, or the day our records of them begin. Open States may list only the latest part of a longer time in the seat. For members of Congress, it is the first day of a two-year Congress in our records. A lawmaker may have served longer.',
        ],
        [
          'Indiana vote records name members by last name. We match each name to the member who sat in that chamber on the day of the vote. When we cannot be sure, we show the name as the record prints it, without a link.',
        ],
        [
          'Different records use different words for the same vote. We show "Yea" and "Aye" as Yes, "Nay" as No, and "Not Voting" as Did not vote. In an impeachment trial, "Guilty" shows as Yes and "Not Guilty" as No. Any other choice, such as a name in a vote for Speaker, is shown as recorded.',
        ],
      ),
      paragraph(
        'If something looks wrong, please tell us. Include the web address of the page and what looks wrong. Email: ',
        link(CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF),
        `. We aim to reply ${CORRECTIONS_REPLY_AIM}.`,
      ),
      paragraph(
        'If the mistake is in our work, we fix it. If it is in the official record, we tell you where to report it.',
      ),
    ],
  },
  {
    id: 'open-source',
    heading: 'Open source and license',
    blocks: [
      paragraph(
        'The code that runs this site is open source under the ',
        link('GNU Affero General Public License, version 3', AGPL_URL),
        '. Anyone who runs a changed version as a website has to offer its users the full source code of their version.',
      ),
      repositoryParagraph(REPOSITORY_URL),
      paragraph(
        'People who contribute code agree to a ',
        link('contributor license agreement', CONTRIBUTOR_LICENSE_AGREEMENT_PATH),
        `. It lets ${OPERATOR_NAME} change the license later. For example, the project might move to a nonprofit.`,
      ),
      paragraph(
        `The names "just_us" and "just us" belong to ${OPERATOR_NAME}. A copy of this site that changes its rules on privacy or neutrality has to use a different name. Read the `,
        link('trademark and fork policy', TRADEMARK_POLICY_PATH),
        '.',
      ),
    ],
  },
  {
    id: 'who-runs-this',
    heading: 'Who runs this site',
    blocks: [
      paragraph(
        `One person built this site and runs it: ${OPERATOR_NAME}, a software engineer. It is a personal project.`,
      ),
      paragraph(
        'The site is not connected to any political party, campaign, or lawmaker. No employer has a part in it.',
      ),
      paragraph(
        `${OPERATOR_NAME} runs the site as an individual. It is not a company or a nonprofit.`,
      ),
      paragraph(
        `${OPERATOR_NAME} pays for the site personally and takes no money from anyone else. If enough people find it useful, it may become a nonprofit later.`,
      ),
    ],
  },
];
