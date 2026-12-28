# M2-28 design: marketing copy kit (v0.1, 2026-12-28)

Card: `kanban/cards/M2-28-marketing-copy-kit.md`. Research: `docs/research/M2-28-marketing-fact-base.md` (cited as FB§n).
Code read at `main` (`74900c6`). No network. One read-only query against the local `justus` database, to test the SQL in §6.

The drafts in Appendix A were run through a prototype of the checks in §3. All six files pass: no sentence is over 25
words, the highest file mean is 13.3, every sentence has a footnote, and no banned word or forbidden claim is left. All
pinned quotes in Appendix B were found in their sources.

## 1. Context and scope

This card delivers six Markdown templates under `docs/marketing/`, one `figures.json`, a small renderer, and tests that
hold the copy to the site. The kit is for publication after M5, when the production instance is up and `noindex` is lifted.

Wording rules for the whole kit:

| Rule | Choice | Why |
|---|---|---|
| Word for lawmakers | **legislators** | The home page header says "Find your legislators" and "All legislators". Titles, footer and lookup results also use it. "Lawmakers" appears only in methodology prose. A test bans "lawmaker" in the kit. |
| Name | `just us`, lowercase, one space, also at the start of a sentence | `SITE_NAME` in `document-title.ts` |
| Voice | Neutral third person. "The site", never "we", "our" or "I". Imperatives such as "Enter an address" are allowed. | Card |
| Summaries | "official summaries, word for word", and "plain-language pages" for our own pages | Orchestrator decision 2 |
| Spelling | American; "email", not "e-mail" | The site writes "email address" |
| Digest | One sentence in the whole kit, in the FAQ: "A free email digest is planned for later in 2027." No sign-up. | Decision 6 |
| Privacy | The pinned sentences in §3.5, word for word | Decision 7 |

**Non-goals.** No PDF or HTML layout of the one-pager. No images (M2-29 makes the card images). No contact lists, posting,
sending or scheduling. No change to site copy: the home meta description belongs to M2-29. `README.md`, `CLAUDE.md` and
`package.json` also say "plain-English"; they are not part of the kit and are left alone. No quotes from people.

## 2. Module layout

```
docs/marketing/
  README.md                 how to render, the publication checklist (§4.3), what the tokens mean
  figures.json              every count, seat number and date used in the prose
  figures.sql               the read-only query that produces the counts (§6)
  launch-announcement.md    template, about 300 words
  one-pager.md              template, at most 400 words so it fits one printed Letter page
  social-posts.md           template, launch week x5 and session start x3
  press-release.md          template: release, boilerplate, notes for editors, contact
  outreach-email.md         template: subject, three openers, one body
  faq.md                    template
  dist/                     rendered output; already git-ignored by the root `dist/` rule

packages/web/scripts/
  render-marketing.ts               thin command: reads, renders, writes dist/
  marketing/marketing-figures.ts    zod schema for figures.json, display formatting
  marketing/marketing-sources.ts    footnote registry: id -> fact base section and pinned evidence
  marketing/render-template.ts      tokens and footnotes -> review or publish text (pure)
  marketing/checkable-text.ts       Markdown-to-sentences adapter (pure)
  marketing/forbidden-claims.ts     the 18 claims as rules
  marketing/*.test.ts               one unit test file per module
  marketing/marketing-kit.test.ts   the checks over the real templates (§8)

packages/web/src/testing/plain-language.ts   gains STRICT_JUDGEMENT_WORDS (§3.4)
packages/web/src/server/errors.ts            gains WEB_MARKETING_KIT_INVALID
justfile                                     gains `just marketing`
```

The code lives in `packages/web/scripts` because it needs `CORRECTIONS_EMAIL_ADDRESS`, the methodology copy and
`plain-language.ts`. The `web` Vitest project and `tsconfig.node.json` already cover that folder. `tools/` has no project
reference to the web package.

## 3. Public interfaces

### 3.1 Template syntax

Templates use only this Markdown: `#`, `##` and `###` headings, `- ` lists, paragraphs, `[text](https://…)` links, `**strong**`,
simple pipe tables, and the two marks below. Anything else throws, so a template cannot take a shape the checks misread.

| Mark | Meaning |
|---|---|
| `{{figures.counts.bills}}` | A value from `figures.json`, formatted for display. The path must be in `FIGURE_PATHS`. |
| `{{contact}}` | `CORRECTIONS_EMAIL_ADDRESS` from `site-operator.ts`. The address is never typed in a template. |
| `.[^summaries]` | Footnote mark, after the sentence's closing punctuation, or at the end of a line that has none (a web address, a contact line). Marks can be stacked. |
| `[^no-claim]` | Reserved: this sentence states no fact (a greeting, "Corrections are welcome."). |

Footnote definitions are not typed in templates. The renderer writes them from the registry, so six files share one list.

### 3.2 Figures

```ts
export const READING_ENVIRONMENTS = ['laptop-copy', 'staging', 'production'] as const;
export type ReadingEnvironment = (typeof READING_ENVIRONMENTS)[number];

const count = z.number().int().nonnegative();
export const marketingFiguresSchema = z.strictObject({
  reading: z.strictObject({ takenOn: z.iso.date(), environment: z.enum(READING_ENVIRONMENTS) }),
  seats: z.strictObject({ generalAssembly: count, congress: count }),
  counts: z.strictObject({
    bills: count,
    federalBills: count,
    indianaBills: count,
    federalBillsWithSummary: count,
    indianaBillsWithSummary: count,
    rollCallVotes: count,
  }),
  dates: z.strictObject({
    launchMonth: z.string().regex(/^\d{4}-\d{2}$/), // 2027-01 -> 'January 2027'
    sessionYear: z.string().regex(/^\d{4}$/), // '2027'
    sessionDeadline: z.iso.date(), // 2027-04-29
    digestPlannedFor: z.string().min(1), // 'later in 2027'
    federalVotesFrom: z.iso.date(),
    indianaVotesFrom: z.iso.date(),
  }),
});
export type MarketingFigures = Readonly<z.infer<typeof marketingFiguresSchema>>;

/** Every token path a template may use. */
export const FIGURE_PATHS = [
  'reading.takenOn',
  'seats.generalAssembly',
  'seats.congress',
  'counts.bills',
  'counts.federalBills',
  'counts.indianaBills',
  'counts.federalBillsWithSummary',
  'counts.indianaBillsWithSummary',
  'counts.rollCallVotes',
  'dates.launchMonth',
  'dates.sessionYear',
  'dates.sessionDeadline',
  'dates.digestPlannedFor',
  'dates.federalVotesFrom',
  'dates.indianaVotesFrom',
] as const;
export type FigurePath = (typeof FIGURE_PATHS)[number];

/** Counts as '3,928'; dates as 'April 29, 2027'; months as 'January 2027'. */
export function displayFigures(figures: MarketingFigures): Readonly<Record<FigurePath, string>>;
```

The schema also refines that `federalBills + indianaBills = bills` and that neither summary count is above its bill count.

### 3.3 Sources and renderer

```ts
export type SourceEvidence =
  /** `quote` must be in the methodology page's plain text (toPlainText). */
  | { readonly kind: 'methodology'; readonly quote: string }
  /** `quote` must be in the repository file, compared with white space collapsed. */
  | { readonly kind: 'file'; readonly path: string; readonly quote: string }
  /** Counts: the evidence is figures.json's reading. */
  | { readonly kind: 'figures' }
  /** Written ahead of another card. Blocks --publish until replaced with a pinned quote. */
  | { readonly kind: 'awaiting'; readonly card: 'M2-25' | 'M2-29'; readonly note: string };

export interface MarketingSource {
  /** e.g. '§2' of the fact base. */
  readonly factBaseSection: string;
  readonly evidence: SourceEvidence;
}
export const NO_CLAIM_MARK = 'no-claim';
export const MARKETING_SOURCES = { /* Appendix B */ } as const satisfies Readonly<Record<string, MarketingSource>>;

export const RENDER_MODES = { review: 'review', publish: 'publish' } as const;
export type RenderMode = (typeof RENDER_MODES)[keyof typeof RENDER_MODES];

export type TemplateProblem =
  | { readonly kind: 'unknown-token'; readonly token: string }
  | { readonly kind: 'unknown-source'; readonly id: string }
  | { readonly kind: 'awaiting-card'; readonly id: string; readonly card: string }
  | { readonly kind: 'reading-not-publishable'; readonly reason: string };

export interface RenderInput {
  readonly template: string;
  readonly figures: MarketingFigures;
  readonly contact: string;
  readonly mode: RenderMode;
  /** Today in Indiana time, YYYY-MM-DD. */
  readonly today: string;
}
/** Pure. review: tokens filled, footnote definitions appended. publish: tokens filled, marks removed. */
export function renderTemplate(input: RenderInput): Result<string, readonly TemplateProblem[]>;
```

`review` output is what Dakota reads at gate 2: real figures, with every source under the text. `publish` output is ready to
paste. In `publish` mode a render fails when a used source is `awaiting`, when the reading is a `laptop-copy`, or when
`reading.takenOn` is not today.

### 3.4 Checker adapter and word lists

```ts
export interface CheckableSentence {
  /** Plain text: no marks, links read as their text. */
  readonly text: string;
  readonly sourceIds: readonly string[];
}
export interface CheckableText {
  /** Paragraph and list-item sentences. Feeds the length, mean and footnote checks. */
  readonly sentences: readonly CheckableSentence[];
  /** Every line a reader sees, headings and table cells included. Feeds the word and claim checks. */
  readonly allLines: readonly string[];
}
/** Pure. Input is a template after tokens are filled. Throws MarketingKitInvalidError on unsupported Markdown. */
export function toCheckableText(markdown: string): CheckableText;
```

- **Footnote marks.** `sentencesOf` splits on punctuation followed by a space, so `done.[^a] Next` would not split. The
  adapter first moves the marks in front of the punctuation (`done[^a]. Next`), calls the exported `sentencesOf`, then
  reads and removes the marks of each sentence. The splitter itself does not change.
- **Headings and tables** stay out of `sentences`, because short headings would pull the mean down. They stay in
  `allLines`, so a banned word cannot hide in one.
- **Limits** are the existing exports: `MAX_WORDS_PER_SENTENCE` (25) per sentence and `MAX_MEAN_WORDS_PER_SENTENCE` (16)
  per file. `BANNED_IDIOMS` and `BRITISH_SPELLINGS` also apply.
- **Why a new adapter.** `readMarkdownPlainText` throws on `###` and knows no tables or footnotes. It guards two legal
  documents, so its narrow subset stays as it is.

**Neutrality list.** The legislator page acceptance list has the most words, but it bans "just" and so the product's name.
The strictest list without "just" is the one in `packages/web/src/methodology-claims.adversarial.test.ts:60-61` (failed,
sweeping, obstruct*, woke, pro-life, anti-* and others). It lacks words the shared list has, such as "should", "must",
"historic" and "unbiased". The kit therefore applies **both** that list and the exported `JUDGEMENT_WORDS`. The
adversarial list moves unchanged to `plain-language.ts` as `STRICT_JUDGEMENT_WORDS`, and the adversarial test imports it.

### 3.5 Pinned privacy sentences

```ts
/** True after M2-25 merges. Every template that mentions page views carries both sentences word for word. */
export const PAGE_COUNT_SENTENCES = [
  'It counts page views on its own server.',
  'It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.',
] as const;
```

One social post opens with the name, so the check accepts "just us" in place of "It" at the start of either sentence. Today the
methodology page says "no analytics" and "does not log visits", so these sentences are **not yet true of the site's own copy**. Their
source `page-counts` is `awaiting: M2-25`. When M2-25 merges, someone reads its final methodology text, corrects these
sentences if needed, and replaces `awaiting` with a pinned quote.

### 3.6 Forbidden claims

```ts
export interface ForbiddenClaimRule {
  readonly id: number;
  /** The item's exact text in FB§10. A test compares the two. */
  readonly claim: string;
  readonly patterns: readonly RegExp[];
  /** Sentences each rule must catch, so a pattern cannot go dead. */
  readonly examples: readonly string[];
  /** Exact kit sentences that match but deny the claim. */
  readonly allowedSentences: readonly string[];
}

export const FORBIDDEN_CLAIM_RULES: readonly ForbiddenClaimRule[] = [
  {
    id: 1,
    claim: '"Plain-English summaries", "we explain what bills mean", or any rewritten or AI-written summary.',
    patterns: [
      /\bplain[- ]English\b/i,
      /\bexplains? what (?:the )?(?:bills?|votes?|laws?)\b/i,
      /\bAI\b|\bmachine-written\b|\brewritten\b/,
    ],
    examples: ['Plain-English summaries.', 'It explains what bills mean.', 'AI summaries.'],
    allowedSentences: [],
  },
  {
    id: 2,
    claim: '"Every bill has a summary" (see the coverage counts).',
    patterns: [
      /\b(?:every|each) bill has\b/i,
      /\ball bills have\b/i,
    ],
    examples: ['Every bill has a summary.'],
    allowedSentences: [],
  },
  {
    id: 3,
    claim: '"Get email updates", "sign up", "subscribe", "alerts", or a digest date. Digest is coming only.',
    patterns: [
      /\bsign(?:ing)?[- ]?ups?\b|\bsubscri(?:be|bers?|ption)\b|\bnewsletter\b|\balerts?\b|\bemail updates\b|\bemail digest\b/i,
    ],
    examples: ['Sign up today.', 'Subscribe.', 'Get email updates.', 'The email digest starts in May.'],
    allowedSentences: ['There are no accounts and no sign-ups.', 'A free email digest is planned for later in 2027.'],
  },
  {
    id: 4,
    claim: '"Open source on GitHub", "read the code today", or any repository link.',
    patterns: [
      /\bGitHub\b|\bgit(?:lab|hub)\.com\b|\brepository\b|\bread the code\b/i,
      /\bcode is (?:now )?(?:available|public|published|open)\b/i,
    ],
    examples: ['Open source on GitHub.', 'Read the code today.', 'The code is public.'],
    allowedSentences: [],
  },
  {
    id: 5,
    claim: '"Accessible", "WCAG compliant", "certified", "screen-reader tested", or "every page is checked in a browser".',
    patterns: [
      /\baccessible\b|\bcomplian(?:t|ce)\b|\bconform(?:s|ant|ance)?\b|\bcertified\b|\bscreen[- ]readers?\b/i,
      /\b(?:every|each) page is (?:checked|tested)\b/i,
    ],
    examples: ['An accessible site.', 'WCAG compliant.', 'Every page is checked in a browser.'],
    allowedSentences: [],
  },
  {
    id: 6,
    claim: '"No analytics" or "we do not record which pages people view" in copy that outlives M2-25.',
    patterns: [
      /\bno analytics\b/i,
      /\bdoes not (?:record|count|log|track)\b[^.]*\b(?:pages?|visits?|views?|visitors?)\b/i,
    ],
    examples: ['It uses no analytics.', 'It does not record which pages people view.'],
    allowedSentences: [],
  },
  {
    id: 7,
    claim: '"We never log anything", "anonymous", "no data collected". District codes and timing are logged per lookup.',
    patterns: [
      /\banonymous(?:ly)?\b|\bno data\b|\b(?:never|not) (?:collects?|logs?)\b|\blogs nothing\b/i,
    ],
    examples: ['It never logs anything.', 'Lookups are anonymous.', 'No data collected.'],
    allowedSentences: [],
  },
  {
    id: 8,
    claim: '"No JavaScript" for the whole site. The accurate form is "works without JavaScript".',
    patterns: [
      /\b(?:no|zero) JavaScript\b|\bJavaScript-free\b/i,
    ],
    examples: ['The site has no JavaScript.'],
    allowedSentences: [],
  },
  {
    id: 9,
    claim: '"Unbiased", "objective", "trusted", "nonpartisan organization", or any claim about a legislator, bill, party or outcome. The first three are in the banned word list.',
    patterns: [
      /\bunbiased\b|\bobjective\b|\btrusted\b|\bnon-?partisan\b/i,
      /\b(?:Republicans?|Democrats?|Democratic|Libertarians?|GOP)\b/,
      /\b(?:H\.?R\.?|S\.?B\.?|H\.?B\.?) ?\d+\b/,
    ],
    examples: ['An unbiased tool.', 'A nonpartisan organization.', 'Republicans voted yes.', 'HB 1001 passed.'],
    allowedSentences: [],
  },
  {
    id: 10,
    claim: '"Nonprofit", "company", "team", "our staff", "donate", "funded by".',
    patterns: [
      /\bnon-?profit\b|\bcompany\b|\bteam\b|\bstaff\b|\bdonat(?:e|es|ions?)\b|\bfunded by\b/i,
    ],
    examples: ['A nonprofit.', 'The team.', 'Donate now.'],
    allowedSentences: ['It is not a company or a nonprofit.', 'This note is for library staff who help people find public information.'],
  },
  {
    id: 11,
    claim: '"Official", "government", or endorsement by the IGA, Congress, the Census Bureau, a library or the League.',
    patterns: [
      /\bofficial (?:site|website|app|tool|partner)\b|\bgovernment (?:site|website|app|tool|service)\b|\bendors(?:e|es|ed|ement)\b|\bon behalf of\b/i,
    ],
    examples: ['The official site.', 'Endorsed by a library.', 'A government website.'],
    allowedSentences: ['This is not a government website.', 'It is not a government website.'],
  },
  {
    id: 12,
    claim: '"All bills", "all votes", "complete history", "since [year]". No committee or voice votes; history starts 2025.',
    patterns: [
      /\b(?:all|every) (?:the )?(?:bills?|votes?|roll calls?)\b(?! (?:summary|page))/i,
      /\bcomplete (?:history|record|list)\b/i,
      /\bsince (?:[A-Z][a-z]+ (?:\d{1,2}, )?)?\d{4}\b/,
    ],
    examples: ['It lists all votes.', 'A complete history.', 'Votes since 2025.'],
    allowedSentences: [],
  },
  {
    id: 13,
    claim: '"All federal bills" or "how all of Congress voted". Only Indiana members are listed.',
    patterns: [
      /\ball federal bills\b|\bhow (?:all of )?Congress voted\b|\b(?:all|every) members? of Congress\b/i,
    ],
    examples: ['All federal bills.', 'See how all of Congress voted.'],
    allowedSentences: [],
  },
  {
    id: 14,
    claim: '"Real time", "live", "instant", "always up to date".',
    patterns: [
      /\breal[- ]time\b|\binstant(?:ly)?\b|\balways (?:current|up[- ]to[- ]date)\b|\blive (?:data|updates?|results?|votes?|feed)\b/i,
    ],
    examples: ['Real-time votes.', 'Instant answers.', 'Live updates.'],
    allowedSentences: [],
  },
  {
    id: 15,
    claim: '"Contact your legislator", "elections", "ballot", "compare", "score", "rate", "watchlist", "app", "SMS", "text alerts", or other states.',
    patterns: [
      /\bcontact (?:your|their) legislators?\b|\belections?\b|\bballots?\b|\bcompar(?:e|es|ison)\b|\bscor(?:e|es|ecard)\b|\brat(?:e|es|ing|ings) (?:legislators?|bills?|votes?)\b|\bwatchlists?\b|\bapp\b|\bSMS\b|\btext (?:alerts?|messages?)\b|\bother states\b/i,
    ],
    examples: ['Contact your legislator.', 'Compare votes.', 'Download the app.', 'Rate legislators.'],
    allowedSentences: ['It has no app and no text messages.'],
  },
  {
    id: 16,
    claim: '"Registered trademark".',
    patterns: [
      /\bregistered (?:trade)?mark\b|\u00ae/i,
    ],
    examples: ['A registered trademark.'],
    allowedSentences: [],
  },
  {
    id: 17,
    claim: 'A content licence such as "CC BY", or "free to reprint".',
    patterns: [
      /\bCC[- ]BY\b|\bCreative Commons\b|\bpublic domain\b|\breprint(?:ed|s)?\b|\bfree to (?:use|copy|share|republish)\b/i,
    ],
    examples: ['CC BY 4.0.', 'Free to reprint.'],
    allowedSentences: [],
  },
  {
    id: 18,
    claim: 'User numbers, testimonials or partners.',
    patterns: [
      /\b\d[\d,]* (?:users|visitors|readers|residents|people|lookups)\b|\b(?:thousands|hundreds|millions) of\b|\btestimonials?\b|\bpartner(?:s|ed|ship)?\b|\bused by\b/i,
    ],
    examples: ['5,000 users.', 'Thousands of residents.', 'Our partners.'],
    allowedSentences: [],
  },
];
```

Patterns cannot cover everything. The reviewer checks these by reading: a legislator's name or a claim about a person
(9), a claim about user numbers in words (18), and any new phrasing of 1, 7 or 11.

## 4. Data flow

### 4.1 `just marketing` (review)

1. Read and parse `docs/marketing/figures.json` with zod.
2. Read the six templates. The list is a constant; a missing file is an error.
3. Render each one in `review` mode with `CORRECTIONS_EMAIL_ADDRESS` as the contact.
4. Write all six to `docs/marketing/dist/review/`, or none if any has a problem.

### 4.2 `just marketing --publish`

The same steps in `publish` mode, writing to `docs/marketing/dist/publish/`. The social posts hold no record counts, so
posts rendered on launch day stay correct through launch week.

### 4.3 Publication checklist (goes in `docs/marketing/README.md`)

1. M5 is done, and `https://just-us.fyi/` no longer sends `X-Robots-Tag: noindex`.
2. M2-25 and M2-29 are merged, and no source is `awaiting`.
3. Run `figures.sql` on the instance that serves the site. Update `counts`, the two vote dates and `reading`.
4. Check `launchMonth`. If the launch moved, change it in `figures.json`.
5. Run `just test packages/web/scripts/marketing`, then `just marketing --publish`.
6. Read the output once from top to bottom, then post it.

There is no `--since` or incremental path.

## 5. Error taxonomy

| Failure | Handling |
|---|---|
| Unknown token or source, awaiting card, unpublishable reading | Typed `TemplateProblem`s, collected across all files |
| Those problems at the command | One `MarketingKitInvalidError` (code `WEB_MARKETING_KIT_INVALID`) listing file and problem; exit 1, nothing written |
| `figures.json` missing, not JSON or off schema | `MarketingKitInvalidError` naming the path and the field |
| Unsupported Markdown in a template | `MarketingKitInvalidError` with the line |
| Unknown command flag | `MarketingKitInvalidError` with the usage line |

## 6. Idempotency, rate limits, and retries

The renderer is a pure function of the templates, `figures.json`, the contact constant and the date. Re-running it
overwrites `dist/` with the same bytes. It opens no network or database connection, so quotas and retries do not apply.

The counts come from a person running `docs/marketing/figures.sql` on the serving instance. `just-us-status` does not print them.

```sql
begin transaction read only;
with live_bills as (select id, level from bills),
summarised_bills as (
  select distinct b.id, b.level from live_bills b
  join bill_versions v on v.bill_id = b.id and v.removed_at is null
  join summaries s on s.bill_version_id = v.id and s.is_current and s.generator in ('crs','lsa')),
live_votes as (select level, voted_on from votes where removed_at is null)
select jsonb_pretty(jsonb_build_object(
  'counts', jsonb_build_object(
    'bills', (select count(*) from live_bills),
    'federalBills', (select count(*) from live_bills where level = 'federal'),
    'indianaBills', (select count(*) from live_bills where level = 'state'),
    'federalBillsWithSummary', (select count(*) from summarised_bills where level = 'federal'),
    'indianaBillsWithSummary', (select count(*) from summarised_bills where level = 'state'),
    'rollCallVotes', (select count(*) from live_votes)),
  'dates', jsonb_build_object(
    'federalVotesFrom', (select min(voted_on) from live_votes where level = 'federal'),
    'indianaVotesFrom', (select min(voted_on) from live_votes where level = 'state'))));
commit;
```

On the local `justus` database this returned 3,928 bills, 2,280 votes, 1,304 of 2,993 and 871 of 935, the same as FB§6. The
implementer commits those values with `environment: "laptop-copy"` and `takenOn: "2026-12-21"`, so review output works now
and `--publish` refuses until a real reading replaces them.

**Schema changes:** none.

## 7. Configuration

| Item | Default | Notes |
|---|---|---|
| `just marketing` | review mode | `{{node_ts}} packages/web/scripts/render-marketing.ts "$@"` |
| `--publish` | off | The only flag |
| Environment variables | none | |

No new dependencies.

## 8. Test plan

All tests are unit tests in the `web` project and run in `just check`. They read repository files, as
`methodology-claims.adversarial.test.ts` already does. No recorded fixtures are needed: the templates are the input, and the unit
tests use short inline Markdown.

| Acceptance criterion | Tests |
|---|---|
| AC1: every factual claim has a source footnote | `marketing-kit.test.ts`: every sentence of every template has at least one mark; every id is in the registry; every registry entry is used; `no-claim` never appears beside another mark. Every `methodology` and `file` quote is in its source today. The sentences marked `no-claim` equal a listed set, so a new one shows up in review. |
| AC1: no claim about legislators | The 18 rules over `allLines`; both neutrality lists; party names and bill numbers (rule 9). The reviewer reads for names. |
| AC2: neutrality and plain language | Per file: no sentence over 25 words, mean at most 16, no idiom, no British spelling, no word from either list. |
| AC3: contact, domain, no private email | No template contains `@` or `mailto:`. In the output, the only email address is `CORRECTIONS_EMAIL_ADDRESS`. Every domain in the prose is `just-us.fyi` or `Congress.gov`. The reply time matches `CORRECTIONS_REPLY_AIM`. |
| AC4: Dakota approves the wording | Gate 2 reads `dist/review/`. |
| Goal: strings and figures cannot drift | No digit in template prose outside a token, except "version 2.2", "version 3" and the Statehouse address (headings are exempt). The seat figures rebuild the methodology's coverage sentence. "The code is not published yet." is allowed only while `REPOSITORY_URL` is null. |
| Decisions | No "lawmaker", "just_us", "Just Us" or first-person word. The digest sentence appears once in the kit. The pinned privacy sentences are word for word. Short social posts are at most 280 characters. The one-pager is at most 400 words. |

Module tests:

- `forbidden-claims.test.ts`: there are 18 rules; each `claim` equals the numbered item in FB§10 with white space collapsed; each
  example is caught by its rule; each allowed sentence is in the kit, so none goes stale.
- `checkable-text.test.ts`: stacked marks, a mark at the end of a line, "U.S.", links, strong text, tables, and a throw on numbered lists, quotes and raw HTML.
- `render-template.test.ts`: both modes, each `TemplateProblem`, and an awaited source that passes review but blocks publish.
- `marketing-figures.test.ts`: display formats, unknown keys, sums that do not add up, and `FIGURE_PATHS` matching the schema.

## 9. Alternatives considered

- **Commit the rendered files.** They would go stale beside the templates and put the mailbox in Markdown. Rejected.
- **Type footnote definitions in each file.** The same 40 or so sources would be repeated across six files. Rejected.
- **Use a Markdown parser (`remark`).** It is a new dependency for a small fixed subset. Rejected.
- **Extend `readMarkdownPlainText`.** It would loosen the guard on the CLA and trademark policy. Rejected.
- **Read counts from the database in the renderer.** It would tie copy to a connection and to whichever database is configured. Rejected.
- **Clever negative patterns for denials** ("not a nonprofit"). Exact allowed sentences are easier to review. Chosen instead.
- **Four separate texts for each social post.** LinkedIn and Facebook share one text here, because nothing in the copy differs. r/Indiana
  gets a text for two of the eight posts, because eight self-posts to one forum is likely to read as spam. Its rules were not checked.

## 10. Open questions for Dakota

1. **Press release dateline.** The draft opens with the date only, because no source says where the release is issued from. Do you want a city there, and which one?
2. **Summary coverage in the FAQ.** The draft gives the numbers (today 1,304 of 2,993 federal bills and 871 of 935 Indiana bills). Keep the numbers, or say only "Some bills have no official summary yet"?
3. **r/Indiana.** Are two posts, each saying "This post is from the person who runs the site.", what you want?
4. **A quote in the press release.** The draft has none, to keep project voice. Reporters often look for one. Leave it out, or will you supply one?

## Appendix A. Draft templates

Starting text for the implementer. Alt text for the images is provisional until M2-29 fixes the words on each card.

### A.1 `launch-announcement.md`

````markdown
# See what Indiana's legislators have done, in one place

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to.[^purpose] It also shows how they voted on the floor of their chamber.[^purpose] The site is at just-us.fyi.[^domain]

## Find five legislators from one address

A visitor enters an Indiana address.[^five-legislators] The site finds five legislators: a U.S. Representative, two U.S. Senators, a State Senator, and a State Representative.[^five-legislators] Each one has a page with recent bills and votes.[^page-limits]

The site covers all {{figures.seats.generalAssembly}} seats in the Indiana General Assembly.[^coverage] It also covers Indiana's {{figures.seats.congress}} seats in Congress.[^coverage]

## Official summaries, word for word

The bill summaries are official summaries, word for word.[^summaries] They come from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] The site does not write or rewrite them.[^summaries] Some bills have no official summary yet, and their pages say so.[^missing-summaries] The site puts these records on plain-language pages and links each bill and vote to its official record.[^official-record]

On {{figures.reading.takenOn}}, the site listed {{figures.counts.bills}} bills and {{figures.counts.rollCallVotes}} recorded votes.[^record-counts] Its federal votes begin on {{figures.dates.federalVotesFrom}}.[^record-counts] Its Indiana votes begin on {{figures.dates.indianaVotesFrom}}.[^record-counts]

## Privacy

The site sends an address to the U.S. Census Bureau to find the districts.[^address-use] It does not save the address.[^address-use] It counts page views on its own server.[^page-counts] It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts]

## Who makes it

One person built the site and runs it: Dakota Lewallen, a software engineer.[^operator] It is a personal project.[^operator] It is not connected to any political party, campaign, or legislator.[^independence]

The site launches in {{figures.dates.launchMonth}}, during the Indiana General Assembly's {{figures.dates.sessionYear}} session.[^launch-window] To report an error or ask a question, email {{contact}}.[^contact]
````

### A.2 `one-pager.md`

````markdown
# just us: what Indiana's legislators have done

just-us.fyi[^domain]

## What it does

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber.[^purpose] It covers the {{figures.seats.generalAssembly}} seats in the Indiana General Assembly and Indiana's {{figures.seats.congress}} seats in Congress.[^coverage]

Bill summaries are official summaries, word for word, from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] Each bill and vote page links to its official record.[^official-record]

## How to use it

- Go to just-us.fyi and enter an Indiana address.[^five-legislators]
- See the five legislators for that address.[^five-legislators]
- Choose a legislator to see recent bills and votes.[^page-limits]

## What it does not do

- It does not show committee votes or voice votes.[^not-shown]
- It does not write or rewrite bill summaries.[^summaries]
- It covers Indiana only.[^indiana-only]

## Privacy

The site sends an address to the U.S. Census Bureau to find the districts.[^address-use] It does not save the address.[^address-use] It counts page views on its own server.[^page-counts] It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts]

## Accessibility

The target is the Web Content Accessibility Guidelines, version 2.2, level AA.[^accessibility-target] Automated tests check contrast, page structure, and layout on small screens.[^accessibility-tests] Every page works without JavaScript.[^works-without-javascript]

## Who makes it

Dakota Lewallen, a software engineer, built the site and runs it as a personal project.[^operator] It is not connected to any political party, campaign, or legislator.[^independence] It is not a government website.[^not-government]

## Contact

Email {{contact}} to report an error or ask a question.[^contact]
````

### A.3 `social-posts.md`

````markdown
# Social posts

## Launch week 1: what the site is

### X, Bluesky, Mastodon

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted.[^purpose] https://just-us.fyi[^domain]

### LinkedIn and Facebook

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted.[^purpose]

It covers the {{figures.seats.generalAssembly}} seats in the Indiana General Assembly and Indiana's {{figures.seats.congress}} seats in Congress.[^coverage] It is a personal project of Dakota Lewallen, a software engineer.[^operator]

https://just-us.fyi[^domain]

### r/Indiana

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted.[^purpose]

It covers the {{figures.seats.generalAssembly}} seats in the Indiana General Assembly and Indiana's {{figures.seats.congress}} seats in Congress.[^coverage] It is a personal project of Dakota Lewallen, a software engineer.[^operator]

This post is from the person who runs the site.[^operator] Corrections are welcome.[^no-claim] https://just-us.fyi[^domain]

### Image alt text: home card

Text card that reads: just us, what your Indiana legislators did.[^card-image]

## Launch week 2: one address, five legislators

### X, Bluesky, Mastodon

One Indiana address leads to five legislators: a U.S. Representative, two U.S. Senators, a State Senator, and a State Representative.[^five-legislators] The site does not save the address.[^address-use] https://just-us.fyi[^domain]

### LinkedIn and Facebook

One Indiana address leads to five legislators: a U.S. Representative, two U.S. Senators, a State Senator, and a State Representative.[^five-legislators] The site does not save the address.[^address-use]

The site sends the address to the U.S. Census Bureau to find the districts.[^address-use] There are no accounts and no sign-ups.[^no-accounts]

https://just-us.fyi[^domain]

### Image alt text: lookup card

Text card that reads: just us, find your legislators.[^card-image]

## Launch week 3: official summaries

### X, Bluesky, Mastodon

The bill summaries on just us are official summaries, word for word.[^summaries] They come from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] https://just-us.fyi[^domain]

### LinkedIn and Facebook

The bill summaries on just us are official summaries, word for word.[^summaries] They come from the Congressional Research Service and the Legislative Services Agency.[^summary-authors]

Some bills have no official summary yet.[^missing-summaries] Their pages say so and link to the bill's text.[^missing-summaries]

https://just-us.fyi[^domain]

### Image alt text: bill card

Text card that reads: just us, bill.[^card-image]

## Launch week 4: sources and corrections

### X, Bluesky, Mastodon

The facts on just us come from Congress.gov, the U.S. Senate, and Open States.[^sources] Each bill and vote page links to its official record.[^official-record] https://just-us.fyi[^domain]

### LinkedIn and Facebook

The facts on just us come from Congress.gov, the U.S. Senate, and Open States.[^sources] Each bill and vote page links to its official record.[^official-record]

Readers can report an error by email.[^contact] The email address is on the site's methodology page.[^contact]

https://just-us.fyi[^domain]

### Image alt text: methodology card

Text card that reads: just us, how this site works.[^card-image]

## Launch week 5: how the site is built

### X, Bluesky, Mastodon

just us uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts] It counts page views on its own server.[^page-counts] Every page works without JavaScript.[^works-without-javascript] https://just-us.fyi[^domain]

### LinkedIn and Facebook

just us uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts] It counts page views on its own server.[^page-counts] Every page works without JavaScript.[^works-without-javascript]

The accessibility target is the Web Content Accessibility Guidelines, version 2.2, level AA.[^accessibility-target] Automated tests check contrast, page structure, and layout on small screens.[^accessibility-tests]

https://just-us.fyi[^domain]

### Image alt text: home card

Text card that reads: just us, what your Indiana legislators did.[^card-image]

## Session start 1: the session

### X, Bluesky, Mastodon

The Indiana General Assembly's {{figures.dates.sessionYear}} session has an adjournment deadline of {{figures.dates.sessionDeadline}}.[^session-deadline] just us lists the bills legislators introduce and how they vote on the floor.[^purpose] https://just-us.fyi[^domain]

### LinkedIn and Facebook

The Indiana General Assembly's {{figures.dates.sessionYear}} session has an adjournment deadline of {{figures.dates.sessionDeadline}}.[^session-deadline] just us lists the bills legislators introduce and how they vote on the floor.[^purpose]

The site checks its Indiana source once a day.[^cadence] Enter an address to find the State Senator and State Representative for it.[^five-legislators]

https://just-us.fyi[^domain]

### r/Indiana

The Indiana General Assembly's {{figures.dates.sessionYear}} session has an adjournment deadline of {{figures.dates.sessionDeadline}}.[^session-deadline] just us lists the bills legislators introduce and how they vote on the floor.[^purpose]

The site checks its Indiana source once a day.[^cadence] Enter an address to find the State Senator and State Representative for it.[^five-legislators]

This post is from the person who runs the site.[^operator] Corrections are welcome.[^no-claim] https://just-us.fyi[^domain]

### Image alt text: home card

Text card that reads: just us, what your Indiana legislators did.[^card-image]

## Session start 2: when votes appear

### X, Bluesky, Mastodon

An Indiana floor vote can take a few days to appear on just us, and sometimes up to a week.[^vote-delay] The votes come from files the Indiana General Assembly posts.[^vote-files] https://just-us.fyi[^domain]

### LinkedIn and Facebook

An Indiana floor vote can take a few days to appear on just us, and sometimes up to a week.[^vote-delay] The votes come from files the Indiana General Assembly posts.[^vote-files]

Each vote page links to its official record.[^official-record] The site does not show committee votes or voice votes.[^not-shown]

https://just-us.fyi[^domain]

### Image alt text: vote card

Text card that reads: just us, vote.[^card-image]

## Session start 3: following one bill

### X, Bluesky, Mastodon

Each Indiana bill on just us has its own page.[^page-types] The page shows the official digest when one exists, and links to the official record.[^missing-summaries] https://just-us.fyi[^domain]

### LinkedIn and Facebook

Each Indiana bill on just us has its own page.[^page-types] The page shows the official digest when one exists, and links to the official record.[^missing-summaries]

The Legislative Services Agency writes the digests.[^summary-authors] The site shows them word for word.[^summaries]

https://just-us.fyi[^domain]

### Image alt text: bill card

Text card that reads: just us, bill.[^card-image]
````

### A.4 `press-release.md`

````markdown
# New site shows what Indiana's legislators have done

FOR IMMEDIATE RELEASE[^no-claim]

{{figures.reading.takenOn}} — A civic website called just us now shows Indiana residents what their legislators have done.[^purpose] The site lists the bills legislators introduced or signed on to, and how they voted on the floor of their chamber.[^purpose] It is at just-us.fyi.[^domain]

A visitor enters an address, and the site finds five legislators.[^five-legislators] They are a U.S. representative, two U.S. senators, a state senator, and a state representative.[^five-legislators]

Bill summaries on the site are official summaries, word for word.[^summaries] They come from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] Each bill and vote page links to its official record.[^official-record]

The site covers the {{figures.seats.generalAssembly}} seats in the Indiana General Assembly and Indiana's {{figures.seats.congress}} seats in Congress.[^coverage] The General Assembly's {{figures.dates.sessionYear}} session has an adjournment deadline of {{figures.dates.sessionDeadline}}.[^session-deadline]

The site sends an address to the U.S. Census Bureau to find the districts and does not save it.[^address-use] It counts page views on its own server.[^page-counts] It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts]

Dakota Lewallen, a software engineer, built the site and runs it as a personal project.[^operator] Lewallen pays for the site personally.[^funding] The site is not connected to any political party, campaign, or legislator.[^independence]

## About just us

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber.[^purpose] Bill summaries are official summaries, word for word, from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] The site is a personal project of Dakota Lewallen, a software engineer.[^operator] It is not a government website.[^not-government]

## Notes for editors

- Write the name as two lowercase words: just us.[^name-style]
- The name belongs to Dakota Lewallen and is not registered.[^name-owner]
- A copy of the site's code may use the name only if it keeps the privacy and neutrality rules.[^name-policy]
- Any copy may say plainly where its code came from.[^name-policy]

## Contact

Dakota Lewallen, {{contact}}[^contact]
````

### A.5 `outreach-email.md`

Send the subject, one opener and the body. The section headings are for the sender.

````markdown
## Subject line

A website that shows what Indiana's legislators have done[^purpose]

## Opener: libraries

This note is for library staff who help people find public information.[^no-claim] A visitor can use the site on a library computer without an account.[^no-accounts]

## Opener: League of Women Voters chapters

This note is for League of Women Voters chapters in Indiana.[^no-claim] The site gives members one place to see bills, votes, and official summaries.[^purpose]

## Opener: civics teachers

This note is for people who teach civics or government in Indiana.[^no-claim] Students can follow one bill from its official summary to its recorded votes.[^official-record]

## Body

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] Enter an address at just-us.fyi to find five legislators, their bills, and their votes.[^five-legislators]

Bill summaries are official summaries, word for word, from the Congressional Research Service and the Legislative Services Agency.[^summary-authors] The site is not connected to any political party, campaign, or legislator.[^independence]

The site sends an address to the U.S. Census Bureau to find the districts and does not save it.[^address-use] It counts page views on its own server.[^page-counts] It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts]

For a group demonstration, use one public address, such as the Indiana Statehouse at 200 W Washington St, Indianapolis, IN 46204.[^example-address] People who share an internet connection also share a limit on lookups.[^shared-limit]

The site is free of ads and takes no money from anyone but its owner, Dakota Lewallen.[^funding] Questions and corrections are welcome at {{contact}}.[^contact]
````

### A.6 `faq.md`

````markdown
# Questions and answers

## What is just us?

just us is a civic tool that shows what Indiana's legislators have done.[^purpose] It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber.[^purpose]

## Who pays for the site?

Dakota Lewallen pays for the site personally and takes no money from anyone else.[^funding] No employer has a part in it.[^independence] It is not a company or a nonprofit.[^legal-status]

## What is the neutrality rule?

The site describes what legislators did and does not judge it.[^neutrality-rule] It shows no editorial text that judges a bill or a legislator.[^neutrality-rule] The site is not connected to any political party, campaign, or legislator.[^independence]

## Where do the facts come from?

- Congress.gov supplies federal bills, official summaries, and U.S. House votes.[^source-congress]
- The U.S. Senate's website supplies U.S. Senate votes.[^source-senate]
- Open States supplies Indiana legislators, bills, official digests, and floor votes.[^source-open-states]
- The U.S. Census Bureau's Geocoder turns an address into district numbers.[^source-census]

This is not a government website.[^not-government] If a page and the official record disagree, the official record is correct.[^official-record]

## Who writes the bill summaries?

Government offices write them, and the site shows them word for word.[^summaries] Federal summaries come from the Congressional Research Service.[^summary-authors] Indiana summaries, called digests, come from the Legislative Services Agency.[^summary-authors] No software writes them.[^summaries]

On {{figures.reading.takenOn}}, {{figures.counts.federalBillsWithSummary}} of {{figures.counts.federalBills}} federal bills had an official summary.[^record-counts] So did {{figures.counts.indianaBillsWithSummary}} of {{figures.counts.indianaBills}} Indiana bills.[^record-counts] When a bill has none, its page says so and links to the bill's text.[^missing-summaries]

## How often does the site update?

It checks Congress.gov and the U.S. Senate about once an hour, and Open States once a day.[^cadence] An Indiana floor vote can take a few days to appear, and sometimes up to a week.[^vote-delay]

## How can a reader report an error?

Email {{contact}} with the web address of the page and what looks wrong.[^contact] The aim is to reply within two weeks.[^reply-aim] A mistake in the site's own work gets fixed.[^corrections] For a mistake in the official record, the reply says where to report it.[^corrections]

## What happens to an address?

The site sends an address to the U.S. Census Bureau to find the districts.[^address-use] It does not save the address.[^address-use] For each lookup, the server logs technical details, such as the time and the districts found.[^lookup-log] That log line never holds the address or the IP address.[^lookup-log]

## Does the site track visitors?

It counts page views on its own server.[^page-counts] It uses no cookies, no ads, and no outside scripts, and it keeps no IP addresses.[^page-counts] There are no accounts and no sign-ups.[^no-accounts]

## How is accessibility tested?

The target is the Web Content Accessibility Guidelines, version 2.2, level AA.[^accessibility-target] Automated tests check contrast, page structure, and layout on small screens.[^accessibility-tests] Automated tests do not find every barrier.[^no-claim] Every page works without JavaScript.[^works-without-javascript] Readers can report a barrier to {{contact}}.[^contact]

## What does the site not do?

- It does not show committee votes or voice votes.[^not-shown]
- It covers Indiana only.[^indiana-only]
- On federal vote pages, it lists only Indiana's members.[^indiana-members-only]
- It has no app and no text messages.[^out-of-scope]

A free email digest is planned for {{figures.dates.digestPlannedFor}}.[^digest-plan]

## What are the rules for the name and the code?

The name is written as two lowercase words: just us.[^name-style] The name belongs to Dakota Lewallen and is not registered.[^name-owner] The code is licensed under the GNU Affero General Public License, version 3.[^code-license] The code is not published yet.[^code-unpublished] A copy of the code may use the name only if it keeps the site's privacy and neutrality rules.[^name-policy] Any copy may say plainly where its code came from.[^name-policy]
````

## Appendix B. Source registry

Pinned sources. "Methodology page" means `toPlainText(METHODOLOGY_SECTIONS)`.

| Id | Fact base | Where | Pinned quote |
|---|---|---|---|
| `purpose` | §2 | methodology page | This site shows what Indiana's lawmakers have done. It lists the bills they introduced or signed on to, and how they voted on the floor of their chamber. |
| `five-legislators` | §2 | methodology page | They are your U.S. Representative, your two U.S. Senators, your Indiana State Senator, and your Indiana State Representative. |
| `coverage` | §2 | methodology page | It covers the 150 members of the Indiana General Assembly (100 in the House and 50 in the Senate). It also covers Indiana's 11 members of Congress (9 in the U.S. House and 2 in the U.S. Senate). |
| `not-government` | §2 | methodology page | This is not a government website. |
| `official-record` | §2 | methodology page | Each bill and vote page links to the official record it came from. If our page and the official record disagree, the official record is correct. |
| `not-shown` | §2 | methodology page | We do not show committee votes or voice votes. |
| `summaries` | §2 | methodology page | Every bill summary on this site was written by a government office. We show it word for word, with its paragraphs and lists. We do not write, shorten, or rewrite summaries, and no software writes them. |
| `summary-authors` | §2 | methodology page | Federal bill summaries come from the Congressional Research Service, part of the Library of Congress. Indiana bill digests come from the Legislative Services Agency, which works for the Indiana General Assembly. |
| `missing-summaries` | §2 | methodology page | Until a summary exists, the bill's page says so and links to the bill's text. |
| `source-congress` | §6 | methodology page | Congress.gov, run by the Library of Congress: federal bills |
| `source-senate` | §6 | methodology page | The U.S. Senate's website: U.S. Senate votes. |
| `source-open-states` | §6 | methodology page | Open States: Indiana lawmakers, bills, authors and sponsors, actions, links to bill text, official digests, and floor votes. |
| `source-census` | §6 | methodology page | The U.S. Census Bureau's Geocoder: it turns an address into district numbers. |
| `cadence` | §6 | methodology page | We check Congress.gov and the U.S. Senate about once an hour. We check Open States once a day |
| `vote-delay` | §6 | methodology page | A vote can take a few days to appear here, and sometimes up to a week. |
| `address-use` | §3 | `packages/web/src/server/lookup/lookup-copy.ts` | We send your address to the U.S. Census Bureau to find your districts. We do not save it. |
| `lookup-log` | §3 | methodology page | It never records your address, your IP address, or anything else about you. |
| `no-accounts` | §3 | methodology page | There are no accounts and no sign-ups. |
| `works-without-javascript` | §3 | methodology page | Every page works without JavaScript. |
| `contact` | §3 | methodology page | Include the web address of the page and what looks wrong. |
| `reply-aim` | §3 | methodology page | We aim to reply within two weeks. |
| `corrections` | §3 | methodology page | If the mistake is in our work, we fix it. If it is in the official record, we tell you where to report it. |
| `indiana-members-only` | §2 | methodology page | On U.S. House and Senate vote pages, we list only Indiana's members. |
| `operator` | §3 | methodology page | One person built this site and runs it: Dakota Lewallen, a software engineer. It is a personal project. |
| `independence` | §3 | methodology page | The site is not connected to any political party, campaign, or lawmaker. No employer has a part in it. |
| `legal-status` | §3 | methodology page | It is not a company or a nonprofit. |
| `funding` | §3 | methodology page | Dakota Lewallen pays for the site personally and takes no money from anyone else. |
| `code-license` | §8.4 | methodology page | The code that runs this site is open source under the GNU Affero General Public License, version 3. |
| `code-unpublished` | §8.4 | methodology page | The code is not published yet. |
| `neutrality-rule` | §4 | `TRADEMARK-POLICY.md` | It shows no summaries written by software, and no editorial text that judges a bill or a lawmaker. |
| `name-owner` | §8.3 | `TRADEMARK-POLICY.md` | They are not registered. They are common-law trademarks |
| `name-policy` | §8.3 | `TRADEMARK-POLICY.md` | only if it keeps two rules. |
| `name-style` | §8.1 | `packages/web/src/server/document-title.ts` | SITE_NAME = 'just us' |
| `page-limits` | §2 | `packages/web/src/server/read-models/legislator-page-limits.ts` | sponsorshipsPerRole: 10 |
| `accessibility-target` | §5 | `CLAUDE.md` | WCAG 2.2 AA. |
| `accessibility-tests` | §5 | `justfile` | axe with contrast, 320px reflow and reduced motion in headless Chromium, first and largest page per type |
| `indiana-only` | §2 | `CLAUDE.md` | **MVP scope:** Indiana only. |
| `out-of-scope` | §2 | `CLAUDE.md` | **Out of scope for MVP:** SMS, native app |
| `digest-plan` | §2 | `CLAUDE.md` | **Digest:** weekly during session, monthly otherwise |
| `launch-window` | §7 | `CLAUDE.md` | **Launch:** Indiana 2027 session, January 2027. |
| `session-deadline` | §7 | `CLAUDE.md` | Apr 29 2027 adjournment deadline (budget session) |
| `domain` | §8.2 | `docs/research/M2-28-marketing-fact-base.md` | just-us.fyi, registered at Namecheap |
| `sources` | §6 | methodology page | Every fact on it comes from a public source: |
| `vote-files` | §6 | methodology page | Open States reads them from files the Indiana General Assembly posts. |
| `page-types` | §2 | `packages/web/src/server/page-types.ts` | BILL_BUILT_PATH_PATTERN |
| `example-address` | §9 | `packages/web/src/components/lookup/lookup-form-validation.ts` | 200 W Washington St, Indianapolis, IN 46204 |
| `shared-limit` | §9 | `packages/web/src/server/lookup/lookup-copy.ts` | If you share an internet connection, such as at a library, other people's lookups count too. |

Sources without a quote:

| Id | Fact base | Evidence |
|---|---|---|
| `record-counts` | §6 | `figures` |
| `page-counts` | §3 | `awaiting` M2-25: page views counted on our own server; no cookies, ads or outside scripts; no IP addresses kept |
| `card-image` | §8.1 | `awaiting` M2-29: the words on each card image and its `og:image:alt` |

## Amendments at review (orchestrator, 2026-12-28)

`[^quote]` marks each quoted sentence, in the press release only. It is exempt from the source and first-person checks,
but not from the word, length and claim checks; Dakota may write a first-person quote. `--publish` needs a `production`
reading taken today, repeats the word and claim checks, and clears `dist/publish` first. The local marker is
`environment: "laptop-copy"`. The digest sentence is "An email digest is planned but is not available yet."
(`digest-plan` pins `docs/plan/milestone-2.md`; `dates.digestPlannedFor` is removed; nothing in the kit pins `kanban/`).
The FAQ also states referrer counting (`referrer-counts`) and unfinished hand testing (`hand-testing`, pinned to the
runbook line "No screen-reader pass has been recorded yet." so the sentence is removed when the passes are recorded).
`sentencesOf` keeps bill-number, month and `U.S.` abbreviations whole (`CONTINUES_AFTER_US` lists the federal bodies; an
unlisted capitalised word after `U.S.` splits the sentence and fails the source test loudly). The checker throws on HTML
entities and invisible characters and decodes backslash escapes. Headings read "Launch week, post N:" and "Session
start, post N:"; the README lists the card image to attach to each post. Gate-2 defaults: dateline INDIANAPOLIS, dated
coverage numbers in the FAQ, two r/Indiana posts, marked `{{quote}}` placeholder.
