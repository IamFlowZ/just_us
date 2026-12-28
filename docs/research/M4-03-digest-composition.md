# M4-03 research: digest composition and cadence

Date: 2026-12-28. Card: `kanban/cards/M4-03-digest-composition-cadence.md`. Main checkout, read-only.

Tags used below:

- **[code]** read in the repository at the named path.
- **[db]** `SELECT` against the dev database `justus` (container `just_us_postgres`, `default_transaction_read_only=on`), 2026-12-28.
- **[web]** fetched or searched 2026-12-28; URL given.
- **[inference]** follows from the above but was not observed.

No live source API was called. Examples identify no legislator or bill.

## 1. Summary

- The legislator page read model has sponsorship groups (10 per role) and recent votes (20). It has **no action lines and no summary text**. Both live in the bill page read model and model. No "summary excerpt" exists anywhere in the site.
- `@just-us/web` has no `exports` field, so no other package can import its formatters or read models by name.
- No page query selects by date range.
- `bill_actions`, `sponsorships` and `vote_positions` have **no `created_at` or `updated_at`**. "First ingested at" cannot be queried for them.
- Indiana has no sponsorship dates (0 of 4,884) and no bill version dates (0 of 1,654). "Added this period" cannot be derived from event dates for either.
- Action keys differ by source: Indiana `order:<n>` (position), federal a content hash. A correction looks like an in-place edit in Indiana and like a new row plus a removed row federally.
- The seeded 2027 session runs 2026-11-17 (Organization Day) to 2027-04-29 (deadline). "In session" read from those columns starts weeks before floor business and, in 2026, ended before the last actions.
- Volume is large. Feb 2026, per legislator per week (161 serving): median 74 actions+votes, p90 211, p99 347, max 553. Five-legislator totals: median about 221, p90 509, max 908.
- Estimated plain text for one legislator-week: median 9.9 to 12.9 KB, max 50 to 91 KB. An average five-legislator February week would be tens of KB of text before HTML markup; Gmail is widely reported to clip HTML above about 102 KB.
- `digest_issues` / `sends` exist. There is no watermark, run ledger or item-level record. `skip_reason` is free text.
- The private tables are revoked from `justus_web_reader`; the jobs container has the owner URL.
- The existing word lists would flag official text often (`should`, `must`) and the site's own vote label `Failed`.

## 2. Reusable read models and formatting

### 2.1 What exists [code]

| Need | Where | Shape / note |
|---|---|---|
| Sponsorship groups | `packages/web/src/server/read-models/query-legislator-page-rows.ts` L3, `assemble-legislator-page-views.ts` | Top N per role across all sessions, ordered by `coalesce(sponsored_on, introduced_on)`. Excludes `withdrawn_on`, `removed_at`. |
| Recent votes | same, L4 | Top N positions, `voted_on desc, voted_at, roll_call_number, source_id, voter_key` (total order). |
| Label rules for a vote | `legislator-page-model.ts` `voteRow` (not exported) | Bill: `"<identifier>: <title>"`; else description cut at 240 chars (`VOTE_DESCRIPTION_MAX_CHARACTERS`); else `question`. |
| Action lines | `bill-page-view.ts` `BillActionView`; `bill-page/bill-page-model.ts` `orderActionsNewestFirst`, `collapseDuplicateActions` (both exported) | Same-day, same-text actions are collapsed **federal only**. |
| Official summaries | `read-models/official-summary-candidates.ts` (generators `crs`, `lsa`; candidate order), `bill-page/official-summary.ts` `selectOfficialSummary` (provenance guard: `model` and `prompt_version` null, `is_current`), `bill-page/summary-markdown.ts` `parseSummaryMarkdown`, `summaryDocumentText` (Markdown to plain text) | Returns the whole text. |
| Dates | `calendar-dates.ts` `formatCalendarDate` | `'YYYY-MM-DD'` gives `October 1, 2026` (UTC, no shift); an ISO instant is shown in `America/Indiana/Indianapolis`. |
| Labels | `legislator-copy.ts` `positionLabel`, `resultLabel`, `partyLabel`, `officeTitle`, `chamberName`, `roleCopy` | `Yes`, `No`, `Present`, `Did not vote`, `Excused`, `Other: <raw>`; `Passed`/`Failed`/recorded wording. |
| Truncation | `truncate-at-word.ts` `truncateAtWord` | Grapheme-safe, adds `…`. |
| Links | `site-routes.ts` `legislatorPath`, `billPath`, `votePath` | Paths, not absolute URLs. `/legislators/<slug>`, `/bills/<us\|in>/<session>/<type>/<number>`, `/votes/us/<congress>/<session>/<chamber>/<roll>`, `/votes/in/<session>/<chamber>/<roll or h-hex>`. |

All of the models, copy, route and date modules above are pure; their imports are types from `@just-us/db`, `zod`, and each other. The `query-*` / `read-*` modules are the database edge.

### 2.2 Other reusable pieces [code]

- `@just-us/geo` (has `exports`): `lookupLegislatorsForDistricts(db, codes, { asOfDate, cycle })` turns stored district codes into the five current legislators, with no Census call. It names `subscribers.district_cycle` as the intended `cycle` input; default `INDIANA_DISTRICT_CYCLE = '2022'`. `indianaCalendarDate(epochMs)` gives the Indiana date. `listRecentSponsorships` / `listRecentVotePositions` are limit-based (max 50), not date-range.
- The holder of a seat depends on `asOfDate`. A period spanning 2026-11-04 or 2027-01-03 has two holders for some seats [inference].

### 2.3 Workspace boundaries [code]

- `packages/web/package.json` has no `exports`; nothing outside web imports it. `tsconfig.json` references web only through `tsconfig.node.json`.
- The jobs image (`deploy/Dockerfile`, target `jobs`) copies all of `packages/`, so web sources are present on disk there.
- A precedent: the M2-26 design (`docs/design/M2-26-weekly-operator-digest.md`) places its composer in `packages/ingest/src/operator-digest/`, run through `deploy/jobs/entrypoint.sh`, and copies words from web with a drift test (`digest-vocabulary.test.ts`) instead of importing. M2-26 is on its own branch, in implementation.
- Possible homes and their costs (not decided): (a) `packages/ingest` or a new `packages/digest` that imports web after web gains `exports`; (b) move the pure formatters and labels to a shared package that both import; (c) copy with drift tests. A new package needs a Dockerfile manifest line, a `tsconfig.json` reference and a lockfile change [code/inference].
- Roles: migration 0004 revokes `subscribers`, `subscriber_districts`, `magic_link_tokens`, `digest_issues`, `sends` from `justus_web_reader`. `deploy/env/jobs.env.example` gives the jobs container `DATABASE_URL` as the owner `justus`. There is no separate "ingest role": the job would run as the owner unless a new role is created.

## 3. What "happened in a period" means

### 3.1 Tables and date columns [code, db]

| Table | Event date | Ingestion stamp | Natural key | Removal | Notes |
|---|---|---|---|---|---|
| `bill_actions` | `acted_on` (date), `acted_at` (federal, optional) | **none** | `(bill_id, source_key)` | `removed_at` | `chamber`, `classification[]` (empty on 2,981 of 7,470 Indiana rows), `description` (1 federal row empty). Index on `acted_on`. |
| `votes` | `voted_on`, `voted_at` | `created_at`, `updated_at` | `(source, source_id)` | `removed_at` | Index on `voted_on`. |
| `vote_positions` | the vote's | **none** | `(vote_id, voter_key)` | `removed_at` | 0 of 61,646 live rows unresolved. |
| `sponsorships` | `sponsored_on` (federal only), `withdrawn_on` (2 rows) | **none** | `(bill_id, source_key)` | `removed_at` | Indiana `sponsored_on` null on all 4,884. |
| `bill_versions` | `published_on` | `created_at`, `updated_at` | `(bill_id, source_key)` | `removed_at` | Null on all 1,654 Indiana and 78 of 4,274 federal rows. |
| `summaries` | CRS `structured.actionDate`; `generated_at` is CRS `updateDate` | `created_at` | version + generator + `input_sha256` | `is_current` | All 871 LSA rows have `generated_at` 2026-12-11 (the backfill day). CRS `generated_at - actionDate`: median 75 days, p90 360 (upper bound on delay, since `updateDate` includes revisions). |
| `terms` | `start_on`, `end_on` | `created_at`, `updated_at` | `(legislator_id, district_id, start_on)` | `removed_at` | Indiana `start_on` may be `derived` (first observed), see `start_source`. |

Events that exist only as event dates: actions, votes. Events that can only be seen by comparing with what was previously seen: Indiana sponsorships and versions, LSA digest arrival (except `summaries.created_at`).

### 3.2 Query shape and idempotency [code]

Half-open ranges on the date columns work directly and are deterministic for a fixed database:

```sql
-- actions on bills a legislator is currently listed on, in [start, end)
select distinct a.id, a.bill_id, a.acted_on, a.sequence, a.description, a.chamber
from bill_actions a
join sponsorships s on s.bill_id = a.bill_id
 and s.legislator_id = $1 and s.removed_at is null and s.withdrawn_on is null
where a.removed_at is null and a.acted_on >= $2 and a.acted_on < $3;

-- floor votes cast in [start, end)
select v.id, v.voted_on, v.voted_at, p.option, p.raw_option
from vote_positions p join votes v on v.id = p.vote_id and v.removed_at is null
where p.legislator_id = $1 and p.removed_at is null
  and v.voted_on >= $2 and v.voted_on < $3;
```

- `period_start` / `period_end` in `digest_issues` are `date`; whether `period_end` is inclusive is not stated in code or `docs/design/schema.md`.
- `distinct` matters: a legislator can hold more than one sponsorship row on a bill, and one bill can involve several of a subscriber's five.
- A current-sponsorship join lists actions dated before the legislator joined the bill (only federal has the date to filter on).
- Same-day order within a bill needs `sequence`, and its direction differs by level (`orderActionsNewestFirst`). Across bills there is no time of day for Indiana (`acted_at` is always null there).
- Re-ingesting with the one-day overlap (`WATERMARK_OVERLAP_MS`) does not duplicate rows: upserts and set replacement are by natural key; unchanged rows are not written; reappearing rows are restored with the same id.

Stability of identity across runs [code]:

- Indiana actions: `source_key = order:<order>`; an upstream insertion shifts later actions into existing rows (same id, new content).
- Federal actions: hash of `[date, time, source code, action code, text]`; any text edit gives a new row and marks the old one removed.
- Federal duplicates: 140 groups (159 extra rows) of same bill/day/text in Feb 2026; Indiana 7 groups.
- Votes restore in place; a vote whose upstream identity changes would appear as a new row with a new `created_at` [inference].

### 3.3 Late-arriving data

How late data can be [code/docs]: Indiana floor votes "a few days, sometimes up to a week" (methodology copy); Congress.gov House votes about one day (`docs/research/congress-gov-api.md`); failed items hold a watermark up to 7 days (`MAX_WATERMARK_HOLD_AGE_MS`); Open States daily quota can stop a run. Schedules (`deploy/systemd`): federal hourly at :17 UTC, Indiana daily 06:30 Eastern, Indiana full Sunday 05:00 Eastern, QA 08:00. The dev data cannot measure real arrival lag (it was backfilled).

The rule is **not decided here** (research stage). The options and what the data supports:

| Option | What it needs | Consequence |
|---|---|---|
| A. Event date only, `[start, end)` | nothing | An action dated in the period but ingested after the send is never reported. |
| B. Event date plus a delay (compose N days after `end`) | nothing | Shrinks, does not close, the gap; digest is later. |
| C. Event date with a catch-up section ("dated earlier, added since the last issue") | a record of what was already reported: item keys per issue (or per subscriber), since actions and positions have no ingestion stamp | Closes the gap. Must cope with the identity behaviour above (an edited federal action would show as new; a shifted Indiana action would not). |
| D. Ingestion time with a watermark per issue | new first-seen columns on `bill_actions`, `sponsorships`, `vote_positions` (migration plus loader change), and a watermark column on `digest_issues` | Backfills and re-hydrations would surface old items as new unless bounded by event date. `now()` is the transaction start, so a row committed after the watermark was read can carry an earlier stamp. |

Whatever the rule, `sends` has one `content_sha256` per (issue, subscriber) and no item list. A hash detects a changed composition; it cannot say which items were already sent.

Removed or corrected rows after a send have no mechanism for a correction notice [code].

## 4. Session calendar and cadence

### 4.1 Data [code, db]

`legislative_sessions`: `level`, `identifier`, `name`, `classification` (`regular`/`special`), `start_on`, `end_on` (nullable), `is_active`, `raw`. Seed (`packages/db/src/seed/legislative-sessions.ts`) owns dates for `state:2027` (2026-11-17 to 2027-04-29, active), `state:2026` (2025-11-18 to 2026-02-27) and `federal:119` (2025-01-03 to 2027-01-03). Ingest fills only null dates. The dev database holds 2009 to 2027 state sessions, including two special sessions. No `federal:120` row yet.

"In session on date D" from data: a `state` row with `start_on <= D` and `end_on >= D` (inclusive, as `end_on` is used for terms; for sessions not otherwise defined). `is_active` is not a date test.

Caveats:

- `start_on` is Organization Day, not the January reconvening.
- `end_on` for 2027 is the statutory deadline, to be replaced with sine die.
- Actions continue after `end_on`: the 2026 session ended 2026-02-27 and its actions run to 2026-03-12 [db]. Week of 2026-03-02 had 1,875 Indiana legislator-action pairs and no votes.
- A special session would need its own row with dates (Open States supplies them; ingest only fills nulls).

2027 dates [code: CLAUDE.md, `docs/research/census-geocoder-and-indiana-context.md`]: Organization Day 2026-11-17; reconvene no later than 2027-01-25; adjourn by 2027-04-29; 120th Congress convenes 2027-01-03. A search summary reports leaders planning to reconvene the House on January 11 and the Senate on January 19 ([web, search result only; the articles returned 403/429, so **unverified**](https://indianacapitalchronicle.com/2026/11/16/indiana-legislative-leaders-plan-latest-start-for-session-in-many-years/)). No official IGA 2027 day calendar was found.

### 4.2 Federal content and the weekly cadence

Congress acts most of the year. Federal, 11 serving, weeks of 2026-06-01 to 2026-09-21 [db]: median 10 actions+votes per legislator-week, p90 45, max 90; 43 of 187 legislator-weeks empty.

Options (not decided):

1. One cadence for everything, set by Indiana's session: federal is monthly off-session (long monthly federal lists: roughly 4 times the weekly figures [inference]).
2. Weekly whenever either level is in session: effectively weekly all year.
3. Split by level (state weekly in session, federal on its own calendar): two streams per subscriber; `digest_issues` is unique on `(cadence, period_start)` and has no level column.
4. Weekly all year, skipping empty weeks.

Boundary facts for any option: `digest_cadence` is `weekly | monthly`; a monthly period and a weekly period can overlap at a session start or end, and nothing in the schema prevents it.

## 5. Volume

Method [db]: Monday-to-Sunday weeks. "Actions" = distinct live actions on bills with a live, non-withdrawn sponsorship (any role) for that legislator. "Votes" = live positions. "Serving" = a term overlapping the week (161; the `legislators` table holds 198, of which 37 are former members with no February term). Sponsorships are as of today, not as of the week.

Feb 2026 (four weeks from 02-02), per legislator-week:

| | p50 | p75 | p90 | p99 | max |
|---|---|---|---|---|---|
| actions, all | 34 | 68 | 115 | 226 | 432 |
| votes, all | 36 | 56 | 121 | 121 | 121 |
| total, all (643 legislator-weeks, 4 empty) | 74 | 148 | 211 | 347 | 553 |
| total, federal (44, 4 empty) | 17 | 29 | 37 | 99 | 99 |
| total, state (599, none empty) | 78 | 155 | 217 | 353 | 553 |

Longest week: week of 2026-02-23, one state legislator, 432 actions on 55 bills plus 121 votes (553). Five of the six longest legislator-weeks are that week. State weekly totals that week: 13,159 action pairs, 18,150 positions.

Five-legislator totals (2 senators x any US House member x any state senator x any state representative, four February weeks, 179,100 combinations; **not geography-aware**, shared bills counted once per legislator): p50 221, p90 509, p99 662, max 908, none empty.

Empty weeks: after session, week of 2026-03-09 had 67 of 150 state legislators with nothing.

### 5.1 Size estimate [db, inference]

Assumption per line: the text fields plus about 20 to 70 characters of date and URL. Excludes summary excerpts, headings and HTML.

| per legislator-week, Feb 2026 | p50 | p90 | p99 | max |
|---|---|---|---|---|
| bills with actions | 9 | 25 | 40 | 59 |
| characters, title repeated on every action line | 12,884 | 33,711 | 55,378 | 91,004 |
| characters, title once per bill | 9,890 | 23,714 | 33,814 | 50,042 |

Means: 17,117 (repeated) and 12,625 (grouped). Five legislators at the mean is about 63 to 86 KB of text.

Field lengths [db]: action `description` average 89 federal / 43 state, p90 266 / 67, max 862; bill `title` p50/p90 41/177 federal, 31/61 state, max 1,955; vote `question` max 82.

### 5.2 Summary excerpts [db]

- Of bills with an action in Feb 2026, an official summary exists for 337 of 338 Indiana and 76 of 173 federal.
- Full text lengths p50/p90/max: CRS 795 / 1,659 / 168,310; LSA 402 / 1,652 / 9,893.
- First paragraph p50/p90: CRS 58 / 331 (1,023 of 1,383 begin with `**`, a bold title line); LSA 402 / 1,652 (first paragraph is usually the whole body).
- There is no excerpt rule in the code. The methodology page says "We do not write, shorten, or rewrite summaries" (`methodology-copy.ts`, section `summaries`). **An excerpt contradicts that published sentence.**
- One excerpt per bill at about 300 characters would add roughly 3 KB (median 9 bills) to 18 KB (max 59) per legislator-week [inference].
- 62 of 935 state bills are "Vehicle Bill." placeholders.

## 6. E-mail constraints

- **Size.** Postmark: `TextBody` and `HtmlBody` up to 5 MB each, message 10 MB ([web](https://postmarkapp.com/support/article/1056-what-are-the-attachment-and-email-size-limits)). Gmail clipping at about 102 KB of HTML is reported by sender-tool vendors, not by a Google page I found ([web](https://help.activecampaign.com/hc/en-us/articles/115001060524), [web](https://help.brevo.com/hc/en-us/articles/360018421540)). Clipping can hide the footer, including the unsubscribe link.
- **Lines.** RFC 5322 §2.1.1: at most 998 characters per line, 78 recommended ([web](https://www.rfc-editor.org/rfc/rfc5322#section-2.1.1)). Official text paragraphs can exceed 998; whether the provider's transfer encoding handles that was not checked.
- **Unsubscribe.** RFC 8058: one HTTPS URI in `List-Unsubscribe`, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, both covered by DKIM, opaque token, no redirect on the POST ([web](https://www.rfc-editor.org/rfc/rfc8058)). `subscribers.unsubscribe_token` exists for it. Headers and provider streams are M4-01/M4-02.
- **No images or tracking.** Card M4-02 sets `TrackOpens=false`, `TrackLinks=None`.
- **Canonical links** [code]: site origin is `SITE_ORIGIN` (`site-origin.ts`; unset gives `https://example.invalid`), a bare https origin in `host.env`. Pages' canonical is origin + the `site-routes.ts` path (M2-29). The M2-26 style jobs path has no `SITE_ORIGIN` in `jobs.env.example`. A job must have it and must not send with the placeholder [inference].
- **Link targets** are built pages; a removed bill or vote has no page after the next site release, and the digest can be composed before the release that includes a new item [inference].

### 6.1 Neutrality and plain-language checks [code, db]

- `packages/web/src/testing/plain-language.ts` (pure, "test-only"): `sentencesOf`, `wordCount`, `MAX_WORDS_PER_SENTENCE = 25`, `MAX_MEAN_WORDS_PER_SENTENCE = 16`, `BANNED_IDIOMS`, `JUDGEMENT_WORDS`, `STRICT_JUDGEMENT_WORDS`, `BRITISH_SPELLINGS`.
- `packages/web/scripts/marketing/wording-problems.ts` `findWordingProblems({ allLines })` runs the word lists and the 18 marketing forbidden claims. Claim rule 3 rejects `subscribe`, `email digest`, `alerts`, so it cannot run unchanged over digest copy.
- `checkable-text.ts` `toCheckableText` (the M2-28 Markdown adapter) accepts a narrow Markdown subset and **throws** on `*`, backticks, `[`, `]`, `{{`, HTML entities and indented lines. It reads templates, not composed e-mails; official text would break it. The word lists and sentence functions work on plain strings.
- Official text trips the lists [db], on a partial word sample (`should must good best historic landmark bipartisan failed radical conservative liberal progressive`): 561 of 1,383 current CRS summaries, 144 of 871 LSA digests, 350 of 26,434 actions, 35 of 2,993 federal and 3 of 935 state titles. A check over a whole composed digest would fail routinely; only strings the project writes are candidates.
- `STRICT_JUDGEMENT_WORDS` includes `failed`, which `resultLabel` prints for a vote.
- The site builds its copy checks as tests, not runtime gates; only `just marketing --publish` runs them over output.

## 7. Schema and ledger versus what composition needs

[code: `packages/db/src/schema/subscribers.ts`, `enums.ts`, `operations.ts`]

| Present | Detail |
|---|---|
| `digest_issues` | `cadence`, `period_start`, `period_end`, `status` (`draft, sending, sent, skipped`), unique `(cadence, period_start)` |
| `sends` | unique `(issue_id, subscriber_id)`; `status` (`queued, sent, delivered, bounced, complained, failed, skipped`), `skip_reason text`, `provider`, `provider_message_id`, `content_sha256`, `queued_at`, `sent_at`, `delivered_at`, `error` |
| `subscribers` | `status` (`pending, active, unsubscribed, bounced, complained`), `unsubscribe_token`, `district_cycle`, `districts_resolved_at` |
| `subscriber_districts` | four rows per subscriber, `removed_at` |

Gaps and mismatches:

- Cards say "confirmed"; the enum value is `active`.
- `skip_reason` is free text. The schema comment and `schema.md` give `'nothing_significant'`; the card requires `'nothing_happened'`. No enum or check exists. Other reasons implied by the cards (redistricting mismatch) have no value yet.
- A redistricting mismatch wants a message to the subscriber; `sends` allows one row per issue, so one row covers either a digest or that notice.
- No issue watermark, composed-at time, item list or per-legislator record. No column for level (see §4.2 option 3).
- `content_sha256` of rendered text changes if copy or link origin changes, not only if facts change [inference].
- `ingest_runs` conventions: `source` is the enum `source_system` (no digest value; adding one is a migration), `scope`, `since`, `started_at`, `finished_at`, `status` (`running, succeeded, failed`), `counts jsonb`, `watermark`, `error`; the store is `packages/ingest/src/common/ingest-run-store.ts`.
- **A digest row in `ingest_runs` would move "Data last updated"**: `readDataFreshness` takes the latest successful run excluding only `source = 'access_log'` (`data-freshness.ts`). `ingest_runs` is also a public table.
- `digest_issues` and `sends` are private until a digest archive exists (`table-access.ts`).

## 8. Methodology page

[code: `packages/web/src/server/methodology/methodology-copy.ts`]

- Section ids are a closed list: `what-this-site-shows, summaries, updates, privacy, accuracy, open-source, who-runs-this`.
- `NO_ACCOUNTS_SENTENCE` ("There are no accounts and no sign-ups. We do not ask for your name or your email address.") becomes false; the code comment says the M4 card must rewrite it and the privacy section. The marketing kit allows that sentence and "An email digest is planned but is not available yet." (`forbidden-claims.ts`, `docs/marketing/faq.md`).
- Limits pinned by `methodology-copy.test.ts`: sentences at most 25 words, mean at most 16, grade-8 target stated in the file header, banned-word scan.

Candidate statements covering what the card asks to be explained. They are raw material for the designer, not approved copy, and depend on the open choices:

- "The email lists what your five lawmakers did in the period."
- "It lists each floor vote they cast."
- "It lists each action on bills they introduced or signed on to."
- "Items are in date order. We do not rank them or leave any out by topic."
- "A very long list stops at a set number. The rest are on the site."
- "If none of your five lawmakers had anything in the period, we do not send an email."
- "We send weekly while the Indiana General Assembly meets, and monthly otherwise."
- "Items our sources add late may appear in a later email, or not at all." (depends on §3.3)
- "Every email has a link to stop all emails."

## 9. Gaps and risks

- Late-arrival and identity rules are undecided and cannot be measured from backfilled data.
- Indiana sponsorship additions and new versions are invisible without new columns or a sent-item record.
- The size cap cannot be "by count only, never by importance" and also lossless: median five-legislator February weeks exceed two hundred items. A date-ordered cut drops the latest (or earliest) days first; a per-legislator cut treats legislators differently by volume. Grouping by bill changes "date order".
- "Every action ... in date order" for bills cosponsored includes every routine action on every cosponsored bill; federal duplicates inflate it unless collapsed, as the bill page does.
- Official summary excerpts conflict with the published no-shortening statement.
- The session calendar columns do not mark floor-business dates; the 2027 January start dates are unverified.
- Five-legislator volume ignores which districts actually overlap.
- Dev data ends 2026-09-30; no off-session Indiana data newer than the 2026 session.

## 10. Open questions for the designer (and Dakota)

1. Late-arriving data: option A, B, C or D in §3.3?
2. Does "official summary excerpt" mean a cut of the text, the whole text, or only a link? The methodology sentence would need to change for a cut.
3. Size: what count cap, per legislator or per e-mail, and which end of the date order is dropped? Is grouping actions under one bill heading consistent with "date order"?
4. Cadence for federal content off Indiana's session (§4.2), and does "in session" start at Organization Day or January?
5. Do Indiana sponsorship additions and new versions count as events at all?
6. Where does the composer live, and do web's pure modules get exported, moved or copied?
7. Run ledger: `ingest_runs` (needs enum value and freshness filter) or `digest_issues`/`sends` alone?
