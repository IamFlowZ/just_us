# M4-03 design: digest composition and cadence

Date: 2026-12-28. Card: `kanban/cards/M4-03-digest-composition-cadence.md`. Research:
`docs/research/M4-03-digest-composition.md` (cited as R§n). Builds on `M4-02-postmark-sender.md` (package
`@just-us/mail`, `deliverSend`, `reconcileSends`, migration 0007) and `M4-01-subscribe-flow.md` (subscribers, tokens,
copy). Neither is implemented yet; this card starts after both are merged.

**[measured]** marks a figure from read-only queries on the dev database on 2026-12-28. **[unverified]** marks Postmark
behavior nobody has observed.

## 1. Context and scope

On a Monday when an issue is due, each active subscriber gets one e-mail about the people who hold their five seats.
For each one, in a fixed order, it lists every new floor vote, then every sponsored or cosponsored bill with new
actions. It goes out weekly while the General Assembly meets and monthly otherwise. A subscriber with nothing new gets
no e-mail.

Delivers: the calendar rule, the fact queries, a pure composer with text and HTML renderers, the run, a preview
command, migration 0008, the timer, and the methodology copy.

**Non-goals**

- Ranking, topics, significance, summaries or excerpts in the e-mail.
- New bill versions, and new sponsorships on bills that have no action within 60 days. The digest reports votes and
  actions only.
- Correction notices, a public archive, per-subscriber settings.
- Sending mechanics, webhooks and suppressions (M4-02).

### 1.1 Where this adds to or departs from the decisions

| Decision | Here | Why |
|---|---|---|
| 3: `ingested_at` defaults to `now()` | It does for new rows. **Existing rows get 1970-01-01** | Adding the column with `now()` would stamp the whole history with the migration time. The next issue would list 60 days of old items as new |
| 3: the window starts at the previous watermark | The **first issue** has no previous one, so it goes by event date | Same reason |
| 3: window is (previous, this] | [previous, this) | The watermark is the start of the oldest open transaction (§4.2). A row stamped at exactly that instant may not be committed yet |
| 3: `votes` gets the column if missing | It has `created_at`, and nothing needs it | What matters is when **this legislator's** position arrived |
| 5: draft → composed → sent | `sending` is renamed to `composed` | The value has never been used. Renaming leaves no dead value |
| 6: 90 KB per message | 90,000 bytes for **each part**; the HTML part is always the larger | Gmail's reported limit of about 102 KB is on the HTML (R§6) |
| 6: link to the rest | The link's words say the page lists **the most recent** items | The legislator page shows 20 votes and 10 bills per role. It does not hold the full list |
| 1: "bill or question label" | A vote on a bill shows the bill **and** the question | "No" on a motion to table and "No" on passage are different facts |
| 7: position words verbatim | The site's words: Yes, No, Present, Did not vote, Excused, or `Other:` and the recorded word | The vote page and the methodology page use them. The e-mail must not disagree with the page it links to |

## 2. Module layout

```
packages/mail/src/digest/
  digest-calendar.ts          pure: which issue is due on a date, and its period
  digest-settings.ts          byte budget, 60 days, last start day, description limit
  digest-templates.ts         every sentence we write
  digest-labels.ts            office titles, seat phrases, position words (copies, §3.6)
  digest-links.ts             absolute links to the site (copies, §3.6)
  digest-activity.ts          pure: fact rows → activity per legislator, ordered and grouped
  digest-document.ts          document types and `fillTemplate`
  compose-digest.ts           pure: activity → document or skip, with the byte budget
  render-digest-text.ts       pure
  render-digest-html.ts       pure
  query-digest-calendar.ts    sessions, previous and open issues, watermark
  query-digest-activity.ts    the two fact queries
  query-digest-recipients.ts  active subscribers, their districts, earlier notices
  digest-issue-store.ts       writes to digest_issues and sends
  run-digest.ts               the run
  preview-digest.ts           composes for given districts and dates; writes nothing
  session-calendar-command.ts sets the reconvening date
packages/shared/src/dates/calendar-dates.ts      formatCalendarDate, moved from web, and addCalendarDays
packages/shared/src/text/truncate-at-word.ts     moved from web
packages/db/drizzle/0008_digest_composition.sql
deploy/systemd/just-us-resident-digest.{service,timer}
```

Changed:

| File | Change |
|---|---|
| `packages/mail/src/cli.ts`, `errors.ts`, `index.ts` | three commands, three error classes, exports |
| `packages/db/src/schema/{legislation,votes,subscribers,enums,table-access}.ts` | §3.1 |
| `packages/db/src/loaders/managed-columns.ts` | `ingestedAt` joins `LOADER_OWNED_COLUMN_KEYS`, so no loader call can overwrite it |
| `packages/geo/src/index.ts` | exports the existing `findCurrentLegislators` |
| `packages/web/src/server/{calendar-dates,truncate-at-word}.ts` | re-export the moved functions; importers unchanged |
| `packages/web/src/server/methodology/methodology-copy.ts`, M4-01's form copy, the marketing kit | §7.3 |
| `deploy/jobs/entrypoint.sh`, `deploy/bin/just-us-{job,deploy}` | words `resident-digest`, `preview-digest`, `session-calendar`; the timer |
| `docs/design/schema.md` | §3.1 |

The word `digest` and the unit `just-us-digest` belong to the operator digest (M2-26), so this card uses
`resident-digest`.

**Dependencies.** No third-party package. `@just-us/mail` gains the workspace package `@just-us/geo`, for "who holds
this seat on this date" and the Indiana date. `geo` depends only on `db` and `shared`, so there is no cycle.

## 3. Public interfaces

### 3.1 Schema changes (migration 0008)

```sql
-- By hand: existing rows predate the column. 'epoch' says "before we recorded this". A constant default does not
-- rewrite the table.
ALTER TABLE "bill_actions"   ADD COLUMN "ingested_at" timestamptz NOT NULL DEFAULT 'epoch';
ALTER TABLE "sponsorships"   ADD COLUMN "ingested_at" timestamptz NOT NULL DEFAULT 'epoch';
ALTER TABLE "vote_positions" ADD COLUMN "ingested_at" timestamptz NOT NULL DEFAULT 'epoch';
ALTER TABLE "bill_actions"   ALTER COLUMN "ingested_at" SET DEFAULT now();
ALTER TABLE "sponsorships"   ALTER COLUMN "ingested_at" SET DEFAULT now();
ALTER TABLE "vote_positions" ALTER COLUMN "ingested_at" SET DEFAULT now();

CREATE TABLE "session_calendar" (
  "session_id"    uuid PRIMARY KEY REFERENCES "legislative_sessions"("id"),
  "reconvenes_on" date NOT NULL,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now()
);

ALTER TYPE "public"."issue_status" RENAME VALUE 'sending' TO 'composed';
ALTER TABLE "digest_issues" ADD COLUMN "watermark" timestamptz NOT NULL;   -- the table is empty
ALTER TABLE "digest_issues" ADD CONSTRAINT "digest_issues_period_end_unique" UNIQUE ("period_end");

ALTER TABLE "sends" ADD COLUMN "message_kind" text NOT NULL DEFAULT 'digest';
ALTER TABLE "sends" ADD COLUMN "truncated_sections" text[] NOT NULL DEFAULT '{}';
ALTER TABLE "sends" ADD CONSTRAINT "sends_message_kind" CHECK (message_kind IN ('digest', 'district_notice'));
```

- `ingested_at` is when a row was first inserted. The loaders never touch a column that a call does not manage, so an
  update or a restore keeps it. No index: both queries reach rows through a legislator or a bill.
- `UNIQUE (period_end)`: every issue ends on a Sunday, whatever its cadence. Two runs that disagree about the cadence,
  because the calendar was edited between them, still cannot create two issues for one Monday.
- `truncated_sections` holds legislator slugs.
- `session_calendar` is `public` in `TABLE_ACCESS`: a session date is a public fact. Reads are covered by the default
  grant.
- `schema.md` also gets: `skip_reason` words `nothing_happened`, `district_cycle_mismatch`, `not_active`, replacing
  `nothing_significant` and `unconfirmed`; `period_end` is inclusive.
- drizzle-kit cannot write the rename or the two-step default, so the SQL is edited by hand and the snapshot is the
  generated one. `just db-check-migrations` must stay green.

### 3.2 Calendar

```ts
export interface SessionWindow {
  readonly identifier: string;
  readonly startOn: IsoDate;
  readonly endOn: IsoDate;               // sine die once known, else the deadline
  readonly reconvenesOn: IsoDate | null; // null: no session_calendar row
}
export interface PlannedIssue {
  readonly cadence: DigestCadence;
  readonly periodStart: IsoDate;
  readonly periodEnd: IsoDate;           // inclusive; always a Sunday
}
export type IssuePlan =
  | { readonly kind: 'due'; readonly issue: PlannedIssue }
  | { readonly kind: 'not-due'; readonly reason: 'off-week' | 'already-issued' | 'too-late' };

/** Pure. `today` is the Indiana calendar date. */
export function planIssue(input: {
  readonly today: IsoDate;
  readonly sessions: readonly SessionWindow[];
  readonly previousPeriodEnd: IsoDate | null;
}): IssuePlan;
/** From January 1, a session under way with no reconvening date is a finding: the cadence would stay monthly. */
export function sessionsMissingReconveningDate(sessions: readonly SessionWindow[], today: IsoDate): readonly string[];
```

The rule. `M` is the latest Monday on or before today; the week just ended is `M-7` to `M-1`.

1. **Weekly** if any day of that week is within `[reconvenesOn, endOn]` of a state session.
2. Otherwise **monthly** if `M` is the first Monday of its month. Otherwise `off-week`.
3. `periodEnd = M-1`. `periodStart` is the day after the previous issue's `periodEnd`. For the first issue ever it is
   `M-7`, or the first Monday of the month before if monthly.
4. An issue may be created on `M` through `M+2` (Wednesday), in case the box was down on Monday. Later is `too-late`,
   and the next issue covers the gap.

One timer and one chain serve both cadences, so periods never overlap and never leave a gap. For 2027, **if** the
reconvening date is January 11:

| Monday | Issue |
|---|---|
| January 4 | monthly |
| January 11 | none (off week) |
| January 18 | weekly, period January 4–17 |
| every Monday to May 3 | weekly; the last one covers the week of April 29 |
| June 7 | monthly, period May 3 – June 6 |

A special session works the same way once it has a sessions row with dates and a calendar row.

### 3.3 Facts

```ts
/** Which rows are new. */
export type DigestWindow =
  /** The first issue, and previews: by event date. */
  | { readonly kind: 'event-dates'; readonly from: IsoDate; readonly to: IsoDate | null; readonly watermark: Date }
  /** Every later issue: by arrival, and dated no earlier than 60 days before the watermark's Indiana date. */
  | { readonly kind: 'arrivals'; readonly previousWatermark: Date; readonly watermark: Date;
      readonly eventDateFloor: IsoDate };

export interface DigestBillReference {
  readonly level: GovernmentLevel; readonly sessionIdentifier: string; readonly billType: string;
  readonly number: number; readonly identifier: string; readonly title: string;
}
export interface DigestVoteRow {
  readonly legislatorId: string; readonly level: GovernmentLevel; readonly chamber: Chamber;
  readonly sessionIdentifier: string; readonly congressSession: number | null;
  readonly rollCallNumber: number | null; readonly sourceId: string;
  readonly votedOn: IsoDate; readonly votedAt: Date | null;
  readonly question: string; readonly description: string | null;
  readonly option: VoteOption; readonly rawOption: string;
  readonly bill: DigestBillReference | null;
}
export interface DigestActionRow {
  readonly legislatorId: string; readonly bill: DigestBillReference;
  readonly actedOn: IsoDate; readonly sequence: number; readonly description: string;
}
export interface LegislatorActivity {
  readonly votes: readonly DigestVoteRow[];           // oldest first
  readonly bills: readonly {
    readonly bill: DigestBillReference;
    readonly actionCount: number;
    readonly latest: { readonly actedOn: IsoDate; readonly description: string };
  }[];                                                // by date of the latest action, oldest first
}
export function queryDigestVotes(db: DatabaseExecutor, legislatorIds: readonly string[], window: DigestWindow): Promise<readonly DigestVoteRow[]>;
export function queryDigestActions(db: DatabaseExecutor, legislatorIds: readonly string[], window: DigestWindow): Promise<readonly DigestActionRow[]>;
/** Pure. */
export function toLegislatorActivity(votes: readonly DigestVoteRow[], actions: readonly DigestActionRow[]): LegislatorActivity;
```

Votes, in the `arrivals` form:

```sql
WITH mine AS (
  SELECT p.vote_id, p.legislator_id, min(p.ingested_at) AS first_seen_at   -- removed rows count: no repeat after a re-key
  FROM vote_positions p WHERE p.legislator_id = ANY($1) GROUP BY 1, 2
)
SELECT … FROM mine m
JOIN vote_positions p ON p.vote_id = m.vote_id AND p.legislator_id = m.legislator_id AND p.removed_at IS NULL
JOIN votes v ON v.id = m.vote_id AND v.removed_at IS NULL
JOIN legislative_sessions s ON s.id = v.session_id
LEFT JOIN bills b ON b.id = v.bill_id  LEFT JOIN legislative_sessions bs ON bs.id = b.session_id
WHERE m.first_seen_at >= $previous AND m.first_seen_at < $watermark AND v.voted_on >= $floor;
```

Actions:

```sql
WITH listed AS (
  SELECT s.bill_id, s.legislator_id, min(s.ingested_at) AS first_seen_at
  FROM sponsorships s WHERE s.legislator_id = ANY($1) GROUP BY 1, 2
  HAVING bool_or(s.removed_at IS NULL AND s.withdrawn_on IS NULL)
)
SELECT … FROM listed l
JOIN bill_actions a ON a.bill_id = l.bill_id AND a.removed_at IS NULL
JOIN bills b ON b.id = a.bill_id  JOIN legislative_sessions s ON s.id = b.session_id
WHERE greatest(a.ingested_at, l.first_seen_at) >= $previous
  AND greatest(a.ingested_at, l.first_seen_at) <  $watermark AND a.acted_on >= $floor;
```

- `greatest(…)` is why `sponsorships` needs the column. A bill's actions can load a day before its sponsors. By the
  action's time alone, no digest would ever show them to the sponsor's constituents.
- A side effect: when a member signs on to a bill, its actions from the last 60 days appear once in that member's list.
- The `event-dates` form replaces the first two bounds with `voted_on` or `acted_on` between `from` and `to`, and keeps
  the `< $watermark` bound.
- Both levels use one statement. The run loads every needed legislator at once (at most 161) and keeps the result.

Grouping, in `toLegislatorActivity`:

- Federal actions with the same bill, day and text count once, as on the bill page. This happens before counting, so
  the number matches the page.
- "Latest" follows the bill page's rule within a day: federal lowest `sequence`, Indiana highest.
- Ties are broken by stored numbers and ids, so the order is total and a rerun gives the same bytes.

### 3.4 Document and composer

```ts
/** A piece of text and who wrote it. */
export type DigestRun =
  | { readonly source: 'template'; readonly text: string }  // a fixed part of DIGEST_TEMPLATES
  | { readonly source: 'fact'; readonly text: string }      // a name, date, count, label
  | { readonly source: 'record'; readonly text: string };   // official text
export type DigestBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3; readonly runs: readonly DigestRun[] }
  | { readonly kind: 'paragraph'; readonly runs: readonly DigestRun[]; readonly href: string | null }
  | { readonly kind: 'list'; readonly items: readonly {
      readonly title: readonly DigestRun[]; readonly href: string;
      readonly lines: readonly (readonly DigestRun[])[] }[] };
export interface DigestDocument { readonly subject: string; readonly blocks: readonly DigestBlock[] }

/** The only way to make a run: fixed parts become 'template', slots keep the source they are given. */
export function fillTemplate(name: DigestTemplateName, slots: Readonly<Record<string, DigestRun>>): readonly DigestRun[];

export interface DigestSeat {
  readonly level: GovernmentLevel; readonly chamber: Chamber;
  readonly district: { readonly name: string; readonly number: number | null };
  /** Null: nobody holds the seat on this date. */
  readonly holder: { readonly slug: string; readonly displayName: string; readonly activity: LegislatorActivity } | null;
}
export interface ComposeDigestInput {
  readonly siteOrigin: string;
  readonly issuedOn: IsoDate;                        // the Indiana date of the watermark
  readonly newSince: { readonly kind: 'first-issue' | 'previous-issue'; readonly date: IsoDate };
  readonly seats: readonly DigestSeat[];             // composeDigest puts them in the fixed order
}
export interface ComposedMessage {
  readonly document: DigestDocument;
  readonly truncatedSections: readonly string[];
  /** SHA-256 of the text part, with the slot in place of the unsubscribe link. */
  readonly contentSha256: string;
}
export type DigestComposition =
  | ({ readonly kind: 'message' } & ComposedMessage)
  | { readonly kind: 'skip'; readonly reason: 'nothing_happened' };

export function composeDigest(input: ComposeDigestInput, maxPartBytes?: number): DigestComposition;
export function composeDistrictNotice(siteOrigin: string): ComposedMessage;
export function renderDigestText(document: DigestDocument, unsubscribeUrl: string): string;
export function renderDigestHtml(document: DigestDocument, unsubscribeUrl: string): string;
```

- Text and HTML come from one document, so they cannot say different things.
- The seat order is U.S. Senators by display name, U.S. Representative, State Senator, State Representative.
- If two people hold a one-person seat in our data, both are listed, as in the lookup.
- An empty seat has one sentence and does not count as something that happened.
- HTML: doctype, `lang="en"`, charset, title, `font-family: system-ui, sans-serif`, `h1`–`h3`, `ul`, `p`, `a`. No
  images, tables, colors or scripts. Every run is escaped.

**Byte budget.** `MAX_PART_BYTES = 90_000` (UTF-8).

1. Reserve the intro, the footer and the short form of every section.
2. In the fixed order, use a section's full form if it still fits, otherwise its short form.
3. Record each shortened section. A later, smaller section can still be full.

The short form is the heading, the counts and the link. If all the short forms together exceed the budget, that is a
programmer error and throws.

### 3.5 Size [measured]

Every combination of House, state Senate and state House districts, week by week, in HTML bytes with the wording in
§7.2:

| Week or period | median | p90 | max |
|---|---|---|---|
| Typical session week (January 19, 2026) | 33 KB | 37 KB | 48 KB |
| Heaviest week (February 23, 2026) | 74 KB | 77 KB | **86 KB** |
| First week after the session | 11 KB | 11 KB | 13 KB |
| Five-week month without state action (from April 6, 2026) | about 66 KB | – | about 82 KB |

Lengths of titles, questions and official text are real; markup, dates and links are estimated per item, because no
renderer exists yet. Weekly figures ignore which districts overlap, so the maximum is an upper bound. The monthly row
adds up separate section figures.

**No message in the 2026 data reaches 90 KB, but the heaviest week is only about 4 KB below.** The fixtures in §8.2
confirm this with the real renderer. Expect shortened sections if
an issue covers two heavy weeks, or if the longer 2027 budget session is busier. The state sections come last and are
the largest, so they are the ones shortened: usually the State Representative.

The figures count vote descriptions cut at 240 characters, the legislator page's limit. Uncut, one Senate vote on many
nominees adds up to 11 KB.

### 3.6 Text shared with the site

Decision 8 rules out importing web. `formatCalendarDate` and `truncateAtWord` are pure and move to `shared`. Labels and
paths use types from `db`, which `shared` must not import, so `mail` has its own small copies. Web already depends on
`mail` (M4-02), so a **parity test in web** compares each copy with the original over the recorded fixtures and every
enum value. A changed path or label fails `just check`.

### 3.7 Run

```ts
export interface RunDigestDependencies {
  readonly db: Database; readonly sender: Sender; readonly postmark: PostmarkApi;
  readonly clock: Pick<Clock, 'now'>; readonly logger: Logger; readonly siteOrigin: string;
}
export interface DigestRunReport {
  readonly plan: IssuePlan;
  readonly outcomes: Readonly<Record<DeliverSendOutcome['kind'], number>>;
  readonly skipped: Readonly<Record<DigestSkipReason, number>>;
  readonly truncatedMessages: number;
  readonly findings: readonly string[];
}
export function runDigest(dependencies: RunDigestDependencies): Promise<DigestRunReport>;

export const DIGEST_SKIP_REASONS = ['nothing_happened', 'district_cycle_mismatch', 'not_active'] as const;
```

## 4. Data flow

### 4.1 One run (`resident-digest`)

1. Stop if `SITE_ORIGIN` is missing or the `example.invalid` placeholder (error). If mail is not configured, log that
   and exit 0.
2. `reconcileSends` (M4-02 §4.2). If tracking is on at Postmark, send nothing and exit 3.
3. **Finish open issues first**, oldest first: any issue that is not `sent`. Its window comes from its own watermark
   and the issue before it.
4. `planIssue`. If nothing is due, exit 0.
5. **Create the issue**: `INSERT … ON CONFLICT DO NOTHING` with status `draft` and the watermark, then read it back.
6. **Load** the recipients, the seat holders and the facts in one `REPEATABLE READ` read-only transaction.
   - Recipients are `active` with `confirmed_at < watermark`.
   - Seat holders are as of the watermark's Indiana date (`findCurrentLegislators`).
7. **Compose** for each recipient and insert one `sends` row, `ON CONFLICT DO NOTHING`:

   | Case | Row |
   |---|---|
   | district cycle is current, something is new | `queued`, `digest`, `truncated_sections` |
   | district cycle is current, nothing is new | `skipped`, `nothing_happened` |
   | cycle differs, not asked yet | `queued`, `district_notice` |
   | cycle differs, already asked | `skipped`, `district_cycle_mismatch` |

   "Asked" means an earlier `district_notice` row for this subscriber that was not skipped, queued after
   `districts_resolved_at`. Someone who looks up their address again and is caught by a later map change is asked again.
8. Status `composed`.
9. **Send**: for each `queued` row, compose again from the loaded facts and call `deliverSend`. The unsubscribe link is
   put in only inside `buildMessage`, after the claim. Stream `broadcast`, tag `sends.id`.
   - If a resumed row now has nothing to show, because its items were removed, it becomes `skipped`,
     `nothing_happened`.
   - `account-problem` stops the run. So do five `not-accepted` in a row.
10. Status `sent` when no `queued` row is left. `unknown` and `failed` rows do not hold it open.
11. One log line with the report: counts, issue id, cadence. No address, district or slug.

An issue is created even with no subscribers, so the chain of watermarks starts.

### 4.2 The watermark

`ingested_at` is the start time of the inserting transaction. A transaction that started before the digest can commit
after it. With `now()` as the watermark, its rows would be in no issue. So:

```sql
SELECT date_trunc('milliseconds', least(now(), min(xact_start))) FROM pg_stat_activity
WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid();
```

- Rows from a transaction still open now are stamped at or after this instant, so they fall in the next issue.
- Rounding down to milliseconds keeps the value exact in JavaScript and is safe.
- The ingest and the digest use the same database role, which is what lets the query see `xact_start`.
- If the result is more than six hours old, or not after the previous watermark, the run throws before creating the
  issue. Something is holding a transaction open.

### 4.3 Late, changed and removed data

| Event | Result |
|---|---|
| Arrives after the issue, dated within 60 days | in the next issue, with its own date |
| Dated the Monday of the issue, already loaded | in this issue; the period is a label, not a filter |
| Dated more than 60 days before the issue | never listed; it is on the site |
| Removed before sending | not listed |
| Removed, then restored | not listed again |
| Federal action whose text was edited | listed again: the source gives it a new key (R§3.2) |
| Indiana action inserted in the middle of a list | the count is right; the line shown is the last one |
| A position corrected from Yes to No | not listed again; the page shows the current record |
| A voter name matched to a legislator later | not listed: the row is old. None exist today |
| An ingest that was failing | "no new" is still true of our records; the items come in the next issue |

### 4.4 Preview (`preview-digest`)

`--districts IN-CD-07,IN-SD-46,IN-HD-97 --from 2026-02-23 --to 2026-03-01 [--html]` prints one message to standard
output, with a dummy unsubscribe link. It uses the event-date window, reads no subscriber table and writes nothing.
This is how the wording and the sizes are checked before anyone gets an e-mail.

## 5. Error taxonomy

Typed results: `IssuePlan`, `DigestComposition`, `DeliverSendOutcome`.

```ts
// added to MAIL_ERROR_CODES
MAIL_DIGEST_DATA_INVALID: 'MAIL_DIGEST_DATA_INVALID',   // a stored row cannot form a link or a label
MAIL_DIGEST_WATERMARK: 'MAIL_DIGEST_WATERMARK',         // §4.2
MAIL_DIGEST_CONFIGURATION: 'MAIL_DIGEST_CONFIGURATION', // no site origin; session or date not valid
```

- All facts become links and labels in step 6, before any `sends` row exists. One bad row stops the whole issue,
  cleanly, just as it stops the site build. The error names the natural key.
- A budget that cannot hold the short forms is an impossible state and throws a plain `Error`.
- Subscriber queries run inside `withSubscriberStoreErrors` (M4-02 §5).

Exit codes: 0 done or nothing due; 1 error, or an account problem; 2 usage; 3 findings (tracking on, no reconvening
date, `failed`, `unknown` or `not-accepted` rows). A non-zero exit fails the unit, which raises the existing alert.

## 6. Idempotency, rate limits, retries

- **Issue:** `UNIQUE (period_end)`. The watermark is written once, so a rerun reads the same window.
- **Recipient:** `UNIQUE (issue_id, subscriber_id)` and the claim in `deliverSend`. Two runs at once send once.
- **Crash:** in `draft`, the rerun inserts the missing rows. In `composed`, it sends the `queued` ones. A row left
  `unknown` is never sent again.
- **Retries:** the timer also fires on Tuesday and Wednesday. These runs finish an open issue or start a missed one.
  Otherwise they do nothing.
- **Rate:** five a second in the HTTP client. 1,000 subscribers take under four minutes.
- **A restored dump loses the record of what was sent.** After any restore, the runbook says to stop this timer until
  the next Monday. Otherwise a Tuesday run can send Monday's issue twice.

## 7. Configuration and copy

### 7.1 Configuration

No new variable. `SITE_ORIGIN` already reaches the jobs container through `compose.yml`; the mail variables are M4-02's.

| Command (`just-us-job …`) | Does |
|---|---|
| `resident-digest` | §4.1 |
| `preview-digest …` | §4.4 |
| `session-calendar --session 2027 --reconvenes-on <date>` | upserts the row; the date must be inside the session |

```ini
# just-us-resident-digest.timer
OnCalendar=Mon..Wed *-*-* 09:00:00 America/Indiana/Indianapolis
Persistent=true
# just-us-resident-digest.service
ExecStartPre=/srv/just-us/bin/just-us-site-release
ExecStart=/srv/just-us/bin/just-us-job resident-digest
TimeoutStartSec=60min
OnFailure=just-us-unit-failed@%n.service
```

09:00 is after the Sunday full rescan, the 06:30 Indiana run and the 08:17 federal run. The release step publishes the
newest pages first, so links work. If it fails, no e-mail goes out and Tuesday tries again.

### 7.2 The e-mail (`DIGEST_TEMPLATES`)

```
Subject: What your Indiana legislators did: digest for January 25, 2027

What your Indiana legislators did

This email lists floor votes and bill actions that are new in our records since January 18, 2027. An item with an
earlier date reached our records late.

The items are in date order. Bill titles, vote questions, and action texts are copied from official records. If a bill
has an official summary, its page shows it.

U.S. Senator for Indiana: {name}
{origin}/legislators/{slug}

Floor votes: 1

- {H.R. 1}: {title}
  January 20, 2027. {On Passage}
  Vote: Yes
  {origin}/votes/us/120/1/senate/4

Bills they introduced or signed on to that have new actions: 2

- {S. 12}: {title}
  4 new actions. The latest was on January 21, 2027: {official text}
  {origin}/bills/us/120/s/12
- {S. 9}: {title}
  1 new action, on January 22, 2027: {official text}
  {origin}/bills/us/120/s/9

Indiana State Representative for House District 97: {name}
{origin}/legislators/{slug}

No new floor votes.
No new actions on bills they introduced or signed on to.

How we make this digest:
{origin}/methodology#digest-contents
You get this email because you asked for it on our site and confirmed. If something looks wrong, reply to this email.
To get no more email from us, open this link:
{origin}/unsubscribe/{token}
You can also stop it through Postmark, the company that delivers our email:
{{{ pm:unsubscribe }}}
just us, {origin}
```

Other templates:

| Case | Text |
|---|---|
| First issue | "This email lists floor votes and bill actions dated {date} or later." |
| Vote on no bill | the title is the description, cut at 240 characters, or the question if there is none |
| Empty official text | "The record has no text for this action." |
| Empty seat | "Our records list no one in this seat." |
| Shortened section | "This list is too long for this email. It has 121 floor votes, and 432 new actions on 55 bills. Our page about {name} lists the most recent ones." |
| Map notice, subject | "Look up your Indiana legislators again" |
| Map notice | "Indiana's district maps have changed since you looked up your legislators. We do not keep your street address, so we cannot tell which districts you live in now. To get the digest again, look up your address and enter your email address. We will not send another digest until you do." Then the `/lookup` link and the footer |

If Dakota wants a postal address (M4-01 §10 Q1), it is one more footer line. The placeholder's form in a text part is
**[unverified]** (M4-02 §4.5).

### 7.3 Site copy

`methodology-copy.ts`, new section after `updates`: id `digest-contents`, heading **"What the email digest contains"**.

1. "The digest is an email about your five lawmakers. It starts with your two U.S. Senators. Then it covers your U.S.
   Representative, your Indiana State Senator, and your Indiana State Representative. The order is always the same."
2. "For each lawmaker, it first lists every floor vote they cast that is new in our records. It gives the date, what
   the vote was on, how they voted, and a link to our page about the vote."
3. "It then lists every bill they introduced or signed on to that has a new action. It gives the number of new actions,
   and the date and official text of the latest one. It links to our page about the bill, which shows every action."
4. "Both lists are in date order. We do not rank items or choose them by topic. Long descriptions of votes are cut
   short, as they are on our pages."
5. "The digest does not include official summaries. If a bill has one, our page about the bill shows it word for word."
6. "We send the digest on Mondays. It comes every week from the day the Indiana General Assembly returns in January
   until its session ends. In the rest of the year, it comes on the first Monday of the month. Votes and bills in
   Congress follow the same schedule."
7. "If none of your five lawmakers has anything new in our records, we do not send an email."
8. "Some records reach us late. A late item appears in the next digest with its own date. We leave out items dated more
   than 60 days before the email. If a source replaces an entry, the entry can appear in two emails."
9. "A digest can be too long for one email. Then we keep whole lists, in the order above, while they fit. A lawmaker
   whose list does not fit gets a count and a link instead."
10. "The digest covers the people who hold your seats on the day we send it. If the district maps change, we cannot
    tell which districts you live in now, because we do not keep your street address. We send one email that asks you to
    look up your address again. Then we stop until you do."

M4-01's form text says "each action", which is no longer true. It becomes:

> "We can email you what these legislators did: their floor votes, and new actions on bills they introduced or signed on
> to. We send it once a week while the Indiana General Assembly meets, and once a month otherwise. If there is nothing
> new to list, we send nothing."

Marketing kit (M2-28): the sentence M4-01 introduces becomes "Readers can ask for an email digest of floor votes and
bill actions after they look up their legislators." The evidence for the `digest` source is this new section.
`forbidden-claims.ts` allows exactly that sentence, and `marketing-kit.test.ts` pins it.

The e-mail, methodology and form texts were run through `plain-language.ts` on 2026-12-28. No sentence is over 25
words, the means are 9.9, 12.3 and about 17 words, and no word is on either judgement list. The form text's mean is
above the methodology page's limit of 16, which does not apply to it.

## 8. Test plan

### 8.1 Acceptance criteria

| Criterion | Tests |
|---|---|
| Composer: nothing happened | `compose-digest.test.ts`: five holders with no activity → skip; four and an empty seat → skip |
| … one legislator only | one with activity, four with the "no new" sentences; all five in the fixed order |
| … long weeks | the recorded heaviest week is complete and under budget; two weeks exceed it (§8.2). One byte under, at and over the budget |
| … cut by order, never by importance | shuffling rows gives the same bytes; reversing the seats gives the same bytes; a small section after a shortened one stays full |
| … redistricting mismatch | `compose-district-notice.test.ts`; `run-digest.integration.test.ts`: asked once, then `district_cycle_mismatch`; asked again after a new lookup and another cycle |
| Cadence from the calendar, start and end | `digest-calendar.test.ts`: the 2027 table in §3.2; no reconvening date; reconvening on a Monday, a Sunday and mid-week; `endOn` moved earlier; first Monday during the session; Wednesday and Thursday starts; a missed week; first issue ever; both daylight-saving weekends; a special session. Property: over 2026–2030 the periods touch and never overlap |
| Idempotent run | `run-digest.integration.test.ts`: a second run sends nothing; two at once send once; a crash after each step of §4.1, then a rerun; `account-problem` resumes on Tuesday |
| Skip reasons recorded | the same file: one subscriber per row of step 7, and one unsubscribed between queue and send |
| Unsubscribe link in every message | `render-digest.test.ts`: both links in both parts, for the digest, a shortened digest and the notice |

### 8.2 Fixtures

Recorded from the dev database by `packages/mail/scripts/record-digest-fixtures.ts`. Public records only:

| Fixture | Content |
|---|---|
| `heaviest-week.json` | the five holders with the most bytes, February 23 – March 1, 2026 |
| `two-weeks.json` | the same five, February 16 – March 1: over the budget |
| `one-legislator.json` | one U.S. Representative, a June 2026 week |
| `nominations.json` | a senator's votes with no bill, including one long list of nominees |

Nothing happened is an empty input. Late arrival and cycle mismatch are integration tests: they load recorded bills
through the real loaders and set `ingested_at`, `watermark` or `district_cycle` directly.

### 8.3 Other tests

| Test | Kind |
|---|---|
| `query-digest-activity.integration.test.ts`: every row of §4.3; an action before its sponsors; a sponsorship withdrawn, removed, or re-added under a new key; rows from 1970 never listed after the first issue; each bound of the window | integration |
| `digest-watermark.integration.test.ts`: a second connection inserts, the watermark is taken, then it commits: the row is in the next issue and only there; stale and backward watermarks throw | integration |
| `digest-activity.test.ts`: federal duplicates collapse before counting; order within a day per level; total order | unit |
| `digest-document.test.ts`: every `template` run in every fixture is a fixed part of `DIGEST_TEMPLATES`; no run is made outside `fillTemplate`; missing and unknown slots throw | unit |
| `render-digest.test.ts`: the two parts have the same words; official text with `<`, `&` and quotes is escaped in HTML and unchanged in text; no `img`, `style` element, color or query string; every link starts with the origin | unit |
| web: `digest-copy.plain-language.test.ts`: word lists and sentence limits over the templates and labels only | unit |
| web: `digest-site-parity.test.ts`: §3.6 | unit |
| web: `methodology-claims.adversarial.test.ts`: 60 days, Monday, the order and the cadence sentence match the constants and the timer | unit |
| `migration-0008*.test.ts`: old rows are 1970, new ones now; upsert and restore keep `ingested_at`; a loader call naming it is refused; the renamed value; the constraints | unit, integration |
| `resident-digest-command.test.ts`: exit codes; no address in any output; the placeholder origin refuses; mail off exits 0 | unit |
| `digest-data-freshness.integration.test.ts`: a run adds no `ingest_runs` row | integration |
| Deploy tests: words, units, `systemd-analyze` | updated |

A11y: axe over the rendered HTML of each fixture. The reviewer reads one message with VoiceOver in Apple Mail.

## 9. Alternatives considered

- **Event dates only, or a delay before sending.** Late Indiana votes would be lost, or every digest would be a week old.
- **A table of items already sent.** Exact, but it is a row per item per issue, and the arrival time gives the same
  answer except when a source changes a key.
- **`now()` as the watermark with a safety margin.** A guess. The oldest open transaction is the exact answer.
- **A `reconvenes_on` column on `legislative_sessions`.** The seed and the ingest own that row; the operator owns this
  date.
- **Two timers, or a separate chain per cadence.** They can overlap at the session's start and end.
- **Storing each composed body in `sends`.** It would let a rerun send identical bytes. It also stores who gets what
  text, which we do not need.
- **Splitting a long digest into two e-mails.** It doubles the sends and still needs a rule for the split.
- **Sharing labels through a new package.** More machinery than two small files and a parity test.

## 10. Open questions for Dakota

1. **Do you approve the ten public statements in §7.3 and the e-mail wording in §7.2?** They go on the methodology page
   and into every message.
2. **On what date does the 2027 session reconvene for our purposes?** We found only an unconfirmed report: House
   January 11, Senate January 19. Recommendation: the earlier of the two, once the General Assembly's calendar confirms
   it. Until it is set, the digest is monthly.
3. **When a digest is too long, is it acceptable that the State Representative's list is usually the one replaced by a
   count?** It follows from the fixed order, because the state lists come last and are the longest. It did not happen
   in the 2026 data, but by our estimate the heaviest week came within 4 KB. The link leads to a page with only the most recent items.
   Recommendation: accept it for launch and watch `truncated_sections`.

## 11. Rollout

1. M4-01 and M4-02 are merged and live, and Postmark has approved the account.
2. Merge and deploy. Migration 0008 runs. The timer is enabled only when mail is configured.
3. Set the reconvening date with `session-calendar`.
4. Run `preview-digest` for three sets of districts over a heavy 2026 week, in text and HTML. Dakota reads them.
5. Subscribe `mailtest@just-us.fyi` and run `resident-digest` by hand on a Monday to Wednesday when an issue is due.
   This is a real issue: every other active subscriber gets it too, so do it before the form is announced. Check:
   - both unsubscribe links, and Postmark's placeholder in the text part **[unverified]**;
   - a line over 998 characters arrives whole **[unverified]**;
   - Gmail does not clip the message.
6. Run it again: nothing is sent.
7. After the first scheduled Monday, read the log line and `sudo just-us-status`.

**Turning it off:** `systemctl disable --now just-us-resident-digest.timer`. Subscribers and unsubscribe links are
unaffected. When it is turned on again, the next issue covers everything since the last one, up to 60 days back.

### 11.1 For the orchestrator

- CLAUDE.md, "Digest": "weekly from the January reconvening to adjournment, monthly otherwise; every new floor vote and
  every sponsored bill with new actions; no ranking; skipped when nothing is new." Commands: `resident-digest`,
  `preview-digest`, `session-calendar`.
- The card still says "date order" for everything, "summary excerpt" and "`ingest_runs`-style ledger". The decisions in
  its log replace all three.
- M4-01's design has the form sentence that §7.3 changes. If M4-01 is not merged yet, use the new sentence there.
- When the session adjourns, put the real date in the seed and re-seed, as for 2026. Until then the digest stays weekly
  to the deadline.
- The restore runbook gets the step in §6.
