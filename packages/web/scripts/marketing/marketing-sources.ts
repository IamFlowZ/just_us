/**
 * The marketing kit's footnote registry (M2-28): every source id a template may cite, the section of
 * docs/research/M2-28-marketing-fact-base.md it comes from, and the sentence that proves it.
 * marketing-kit.test.ts looks every pinned quote up in its source, so copy cannot outlive the fact
 * behind it.
 */

export type SourceEvidence =
  /** `quote` must be in the methodology page's plain text (toPlainText). */
  | { readonly kind: 'methodology'; readonly quote: string }
  /** `quote` must be in the repository file, compared with white space collapsed. */
  | { readonly kind: 'file'; readonly path: string; readonly quote: string }
  /** Counts: the evidence is the reading in figures.json. */
  | { readonly kind: 'figures' }
  /** Written ahead of another card. Blocks --publish until replaced with a pinned quote. */
  | { readonly kind: 'awaiting'; readonly card: 'M2-25' | 'M2-29'; readonly note: string };

export interface MarketingSource {
  /** e.g. '§2' of the fact base. */
  readonly factBaseSection: string;
  readonly evidence: SourceEvidence;
}

/** The mark of a sentence that states no fact (a greeting, "Corrections are welcome."). */
export const NO_CLAIM_MARK = 'no-claim';

/**
 * The mark of each quoted sentence in the press release: a person's own words, so it needs no source
 * and may use the first person. Every other check still applies. Refused in the other templates.
 */
export const QUOTE_MARK = 'quote';

/**
 * The kit's page-view and cookie statements. Every template that mentions page views carries both
 * word for word ("just us" may stand for "It"). They shorten the methodology page's sentences, which
 * the sources `page-counts` and `no-cookies` pin.
 */
export const PAGE_COUNT_SENTENCES = [
  'It counts page views on its own server.',
  'It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.',
] as const;

export const MARKETING_SOURCES = {
  purpose: {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        "This site shows what Indiana's lawmakers have done. It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber.",
    },
  },
  'five-legislators': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        'They are your U.S. Representative, your two U.S. Senators, your Indiana State Senator, and your Indiana State Representative.',
    },
  },
  coverage: {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        "It covers the 150 members of the Indiana General Assembly (100 in the House and 50 in the Senate). It also covers Indiana's 11 members of Congress (9 in the U.S. House and 2 in the U.S. Senate).",
    },
  },
  'not-government': {
    factBaseSection: '§2',
    evidence: { kind: 'methodology', quote: 'This is not a government website.' },
  },
  'official-record': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        'Each bill and vote page links to the official record it came from. If our page and the official record disagree, the official record is correct.',
    },
  },
  'not-shown': {
    factBaseSection: '§2',
    evidence: { kind: 'methodology', quote: 'We do not show committee votes or voice votes.' },
  },
  summaries: {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        'Every bill summary on this site was written by a government office. We show it word for word, with its paragraphs and lists. We do not write, shorten, or rewrite summaries, and no software writes them.',
    },
  },
  'summary-authors': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        'Federal bill summaries come from the Congressional Research Service, part of the Library of Congress. Indiana bill digests come from the Legislative Services Agency, which works for the Indiana General Assembly.',
    },
  },
  'missing-summaries': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote: "Until a summary exists, the bill's page says so and links to the bill's text.",
    },
  },
  'source-congress': {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote: 'Congress.gov, run by the Library of Congress: federal bills',
    },
  },
  'source-senate': {
    factBaseSection: '§6',
    evidence: { kind: 'methodology', quote: "The U.S. Senate's website: U.S. Senate votes." },
  },
  'source-open-states': {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote:
        'Open States: Indiana lawmakers, bills, authors and sponsors, actions, links to bill text, official digests, and floor votes.',
    },
  },
  'source-census': {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote: "The U.S. Census Bureau's Geocoder: it turns an address into district numbers.",
    },
  },
  cadence: {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote:
        'We check Congress.gov and the U.S. Senate about once an hour. We check Open States once a day',
    },
  },
  'vote-delay': {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote: 'A vote can take a few days to appear here, and sometimes up to a week.',
    },
  },
  'address-use': {
    factBaseSection: '§3',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/lookup/lookup-copy.ts',
      quote:
        'We send your address to the U.S. Census Bureau to find your districts. We do not save it.',
    },
  },
  'no-accounts': {
    factBaseSection: '§3',
    evidence: { kind: 'methodology', quote: 'There are no accounts.' },
  },
  'works-without-javascript': {
    factBaseSection: '§3',
    evidence: { kind: 'methodology', quote: 'Every page works without JavaScript.' },
  },
  contact: {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote: 'Include the web address of the page and what looks wrong.',
    },
  },
  'reply-aim': {
    factBaseSection: '§3',
    evidence: { kind: 'methodology', quote: 'We aim to reply within two weeks.' },
  },
  corrections: {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'If the mistake is in our work, we fix it. If it is in the official record, we tell you where to report it.',
    },
  },
  'indiana-members-only': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote: "On U.S. House and Senate vote pages, we list only Indiana's members.",
    },
  },
  operator: {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'One person built this site and runs it: Dakota Lewallen, a software engineer. It is a personal project.',
    },
  },
  independence: {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'The site is not connected to any political party, campaign, or lawmaker. No employer has a part in it.',
    },
  },
  'legal-status': {
    factBaseSection: '§3',
    evidence: { kind: 'methodology', quote: 'It is not a company or a nonprofit.' },
  },
  funding: {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote: 'Dakota Lewallen pays for the site personally and takes no money from anyone else.',
    },
  },
  'code-license': {
    factBaseSection: '§8.4',
    evidence: {
      kind: 'methodology',
      quote:
        'The code that runs this site is open source under the GNU Affero General Public License, version 3.',
    },
  },
  /** Newer than the fact base, whose §8.4 still says "not published yet": public since 2026-12-28 (M2-34). */
  'code-published': {
    factBaseSection: '§8.4',
    evidence: {
      kind: 'methodology',
      quote: 'The code is at https://github.com/IamFlowZ/just_us.',
    },
  },
  'neutrality-rule': {
    factBaseSection: '§4',
    evidence: {
      kind: 'file',
      path: 'TRADEMARK-POLICY.md',
      quote:
        'It shows no summaries written by software, and no editorial text that judges a bill or a lawmaker.',
    },
  },
  'name-owner': {
    factBaseSection: '§8.3',
    evidence: {
      kind: 'file',
      path: 'TRADEMARK-POLICY.md',
      quote: 'They are not registered. They are common-law trademarks',
    },
  },
  'name-style': {
    factBaseSection: '§8.1',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/document-title.ts',
      quote: "SITE_NAME = 'just us'",
    },
  },
  'page-limits': {
    factBaseSection: '§2',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/read-models/legislator-page-limits.ts',
      quote: 'sponsorshipsPerRole: 10',
    },
  },
  'accessibility-target': {
    factBaseSection: '§5',
    evidence: { kind: 'file', path: 'CLAUDE.md', quote: 'WCAG 2.2 AA.' },
  },
  'accessibility-tests': {
    factBaseSection: '§5',
    evidence: {
      kind: 'file',
      path: 'justfile',
      quote:
        'axe with contrast, 320px reflow and reduced motion in headless Chromium, first and largest page per type',
    },
  },
  'indiana-only': {
    factBaseSection: '§2',
    evidence: { kind: 'file', path: 'CLAUDE.md', quote: '**MVP scope:** Indiana only.' },
  },
  'out-of-scope': {
    factBaseSection: '§2',
    evidence: {
      kind: 'file',
      path: 'CLAUDE.md',
      quote: '**Out of scope for MVP:** SMS, native app',
    },
  },
  'launch-window': {
    factBaseSection: '§7',
    evidence: {
      kind: 'file',
      path: 'CLAUDE.md',
      quote: '**Launch:** Indiana 2027 session, January 2027.',
    },
  },
  'session-deadline': {
    factBaseSection: '§7',
    evidence: {
      kind: 'file',
      path: 'CLAUDE.md',
      quote: 'Apr 29 2027 adjournment deadline (budget session)',
    },
  },
  domain: {
    factBaseSection: '§8.2',
    evidence: {
      kind: 'file',
      path: 'docs/research/M2-28-marketing-fact-base.md',
      quote: 'just-us.fyi, registered at Namecheap',
    },
  },
  'vote-files': {
    factBaseSection: '§6',
    evidence: {
      kind: 'methodology',
      quote: 'Open States reads them from files the Indiana General Assembly posts.',
    },
  },
  'example-address': {
    factBaseSection: '§9',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/components/lookup/lookup-form-validation.ts',
      quote: '200 W Washington St, Indianapolis, IN 46204',
    },
  },
  'shared-limit': {
    factBaseSection: '§9',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/lookup/lookup-copy.ts',
      quote:
        "If you share an internet connection, such as at a library, other people's lookups count too.",
    },
  },
  'record-counts': { factBaseSection: '§6', evidence: { kind: 'figures' } },
  'page-counts': {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'Our web server counts how many times each page is viewed, by day. It does not keep IP addresses, device details or which pages one person viewed.',
    },
  },
  'no-cookies': {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'The site uses no cookies, no ads, no outside scripts or fonts, and no third-party analytics.',
    },
  },
  'card-image': {
    factBaseSection: '§8.1',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/share/share-cards.ts',
      // The alt-text pattern; marketing-kit.test.ts compares each alt text with shareImageAlt.
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a quote of source code, not a template.
      quote: 'const card = `${endSentence(SITE_NAME)} ${endSentence(label)}`;',
    },
  },
  'lookup-log': {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote:
        'Our server writes a log line for each lookup, so we can fix problems. It records when it happened, which server wrote it, which districts the lookup found, and whether it worked.',
    },
  },
  'lookup-log-limits': {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote: 'It never records your address, your IP address, or anything else about you.',
    },
  },
  'name-policy': {
    factBaseSection: '§8.3',
    evidence: {
      kind: 'methodology',
      quote:
        'A copy of this site that changes its rules on privacy or neutrality has to use a different name.',
    },
  },
  'name-attribution': {
    factBaseSection: '§8.3',
    evidence: {
      kind: 'file',
      path: 'TRADEMARK-POLICY.md',
      quote: 'Any copy may say plainly where its code came from',
    },
  },
  // The plan gives no date, so the kit gives none.
  'digest-plan': {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote: 'An email digest is planned but is not available yet.',
    },
  },
  digest: {
    factBaseSection: '§2',
    evidence: {
      kind: 'methodology',
      quote:
        'After you look up your lawmakers, you can ask for an email digest about them. We then store your email address and the four districts your lawmakers represent.',
    },
  },
  'page-types': {
    factBaseSection: '§2',
    evidence: {
      kind: 'file',
      path: 'CLAUDE.md',
      quote: 'Public pages per legislator, bill, and vote',
    },
  },
  'bill-page-summary': {
    factBaseSection: '§2',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/bill-page/bill-page-copy.ts',
      quote: "summary: 'Official summary', sponsors: 'Sponsors', rollCalls: 'Floor votes'",
    },
  },
  'bill-page-votes': {
    factBaseSection: '§2',
    evidence: {
      kind: 'file',
      path: 'packages/web/src/server/bill-page/bill-page-copy.ts',
      quote:
        "rollCallsCaption: 'Recorded floor votes on this bill, newest first', noRollCalls: 'There have been no recorded floor votes on this bill.'",
    },
  },
  'referrer-counts': {
    factBaseSection: '§3',
    evidence: {
      kind: 'methodology',
      quote: 'It also counts which websites send people here, when a browser shares that.',
    },
  },
  // Delete the FAQ sentence and this source when the VoiceOver passes are recorded: the runbook line
  // changes then, and the test that looks this quote up fails.
  'hand-testing': {
    factBaseSection: '§5',
    evidence: {
      kind: 'file',
      path: 'docs/runbooks/user-journey-acceptance.md',
      quote: 'No screen-reader pass has been recorded yet.',
    },
  },
} as const satisfies Readonly<Record<string, MarketingSource>>;
