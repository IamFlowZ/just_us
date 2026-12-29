# M2-35: senate.gov 403 "Access Denied" from the staging box

Researched 2026-12-28. Tags: **[live]** run today; **[code]** read in this repository; **[card]** staging facts
handed to research (not re-verified, no box access); **[docs]** fetched page; **[third party]** someone else's
report, unverified; **[inference]** reasoning, not proven. Extends `senate-gov-votes-and-crosswalk.md`,
`congress-gov-api.md`, `backfill-2026-10.md`.

## 1. Summary

- senate.gov is behind Akamai Bot Manager: an Apache origin that sets the `bm_s` and `bm_so` cookies. [live + third party]
- Other automated clients report 403s from senate.gov since late October 2026, some with every User-Agent. [third party]
- We send no User-Agent of our own: `DEFAULT_USER_AGENT` is `undefined`, so Node sends `user-agent: node`. [code + live]
- 403 is never retried, and one 403 on a menu or a single vote fails the whole session run (class `fatal`). [code]
- A failed senate run makes `ingest federal` exit 1: the unit fails, and that hour's `OnSuccess` site release is skipped. [code]
- A routine hour is 3 senate.gov requests plus one per vote in the since window; a weekly full pass is one per vote in
  the session (300+) at 2 requests/s. A failed full pass is repeated in full the next hour. [code]
- The cause of our intermittency is **not established**. Rate, client fingerprint and cloud IP reputation all remain
  candidates; section 5 has the SQL that separates the first from the others.
- Nothing pushes an alert. The digest is weekly, so a digest line alone cannot show a block "within a day". [code]
- Every hour re-pages every tracked member's sponsored and cosponsored lists at `limit=250`; one failed page fails
  the bills step. [code]
- Congress.gov cache misses were reported at 60 to 120 s in early December 2026; our per-attempt timeout is 30 s. [third party]

## 2. How we fetch senate.gov

All [code].

| Item | Fact |
|---|---|
| Client | `packages/ingest/src/federal/senate/senate-gov-client.ts` over the shared `HttpClient` |
| User-Agent | none set (`http-client.ts`: `DEFAULT_USER_AGENT = undefined`) |
| Headers sent | `accept: application/xml, text/xml;q=0.9, */*;q=0.1`, `if-modified-since` on incremental menu requests; no cookie jar |
| Rate | `www.senate.gov`: 2 requests/s, burst 2, sequential (`host-policy.ts`) |
| Timeout / retries | 30 s; 4 attempts for 408, 425, 429, 500, 502, 503, 504, timeouts, network errors |
| 403 | `classifyStatus` → `fatal` (thrown at once, no retry); `classifyItemError` → `fatal` for 401/403 (`common/errors.ts`), so no per-item isolation |
| Redirect / 404 | a `not-found` result (senate.gov answers missing files with a 301/302) |

Headers Node adds (**[live]**, local server, Node v24.21.0; the image pins `node:24.24.0`):
`user-agent: node`, `accept-language: *`, `sec-fetch-mode: cors`, `accept-encoding: gzip, deflate`, `connection: keep-alive`.

Requests per hourly run, in order:

1. `LIS_MEMBER/cvc_member_data.xml`, unconditional, every run (about 67 KB; the file is regenerated daily).
2. `vote_menu_119_2.xml` with `If-Modified-Since`, then one detail GET for each vote dated on or after
   (watermark minus 1 day). The watermark is the menu's `Last-Modified`, so during a recess the same votes are
   re-fetched every hour. A 304 does not shrink the window.
3. `vote_menu_119_1.xml` with `If-Modified-Since`; normally no details (closed session, no weekly full pass).

The failing `vote_menu_119_1.xml` is therefore the last request of a burst. [code + inference]
The full pass runs for the latest session every 7 days (`REFRESH_INTERVAL_DAYS`), with no `If-Modified-Since`.
`vote_119_2_00329` failing could be the tail of a full pass or part of the since window; query 3 tells which.

How a failure is recorded:

- `ingest_runs` row: `status='failed'`, `watermark` null, `counts` so far, `error` =
  `HTTP_STATUS: <url> returned HTTP 403: <body preview>` (truncated). The Akamai `Reference #` should be in the preview.
- One session failing does not stop the other or the crosswalk. Any failed report → exit 1 (item failures → 3).
- `just-us-ingest-federal.service`: `SuccessExitStatus=3` only, so exit 1 fires `OnFailure` (a `critical`
  `unit-failed` journal line) and skips `OnSuccess=just-us-site-release.service`. A daily release timer also exists.
- `just-us-status`: failed units, events of 24 h, last ten runs. The next successful hour clears the failed unit,
  and ten rows is less than one hour of history in practice.
- Operator digest: weekly, per-scope succeeded/failed counts and `lastSucceededAt`; no staleness rule.
- `ingest qa` (daily timer 08:00 Indianapolis) has `latest-runs-succeeded`: it flags a block only if the latest run
  of a scope is failed at that moment. A sustained block would be caught by it within a day, in the journal only.

## 3. The Access Denied page and automated access

### 3.1 The one live request

**[live]** 2026-12-28 23:00:24 UTC, from the laptop (not the box), Node `fetch`, default User-Agent `node`, our XML
`Accept`: `GET https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_119_2.xml` → **200**.

```
server: Apache
content-type: text/xml
content-encoding: gzip
last-modified: Sun, 20 Dec 2026 09:00:34 GMT
etag: "3a436-6630cf95bee84"
accept-ranges: bytes
strict-transport-security: max-age=31536000
vary: Accept-Encoding
set-cookie: bm_s=<redacted>; ... Max-Age ~31 days; Secure; HttpOnly
set-cookie: bm_so=<redacted>; ... Max-Age ~1 day; Secure
(238,646 bytes decoded)
```

No `cache-control`, `expires`, `x-cache` or `Akamai-*` header. One success from a residential address says nothing
about the box.

### 3.2 Identification

- `bm_s` / `bm_so` are listed by third-party cookie disclosures as Akamai Bot Manager cookies
  (<https://www.mayoclinic.org/about-this-site/privacy-policy/cookie-list>, <https://www.cookietosser.com/cookie/bm_s>).
  No Akamai primary page for these two names was found. [third party]
- The body `<TITLE>Access Denied</TITLE> … You don't have permission to access "http://…"` is Akamai's edge error
  page (it normally ends in `Reference #…` and an `errors.edgesuite.net` link). The `http://` in the text does not
  mean we requested http: the client uses `https://www.senate.gov`. [third party + code]
- A developer report names Akamai for senate.gov roll-call XML 403s, with a `Reference #18.…` and a suspicion of TLS
  fingerprinting or cloud IP ranges: <https://github.com/LibraryOfCongress/api.congress.gov/issues/441>
  (2026-04-18, closed; LoC referred the reporter to the Senate webmaster, <https://www.senate.gov/general/contacting.htm>). [third party]

### 3.3 Public statements on automated access

- `https://www.senate.gov/robots.txt`: 404 "Requested Page Not Found" today [docs]; on 2026-09-26 it redirected to a
  not-found page [prior research]. No robots rules are published.
- <https://www.senate.gov/general/XML.htm> lists the roll-call XML as a published source; no automation or frequency
  terms. <https://www.senate.gov/usage/internetpolicy.htm> covers Senate offices and says nothing about public
  automated access. No official notice about the blocking was found (not an exhaustive search). [docs]
- <https://americalabs.org/2026-11-30-letter-on-service-interruptions/> (2026-11-30): "Since October, senate.gov has
  been blocking automated access", including "the roll-call vote files". [third party]
- 403s since 2026-10-25: <https://github.com/Votega/votega.org/pull/306>. 403 to scraper and curl while a browser on
  the same machine got 200 (2026-11-02): <https://github.com/unitedstates/congress/pull/327>.
  <https://github.com/wordstodata/words-to-data/issues/476> (2026-11-05) also reports 403. [third party]
- An IP-specific block cleared by changing networks was seen as early as 2017:
  <https://github.com/unitedstates/congress/issues/198>. [third party]

Those reports describe mostly steady refusals. The box succeeds most hours, so it is being scored near a threshold or
limited intermittently rather than blocked outright. [inference]

### 3.4 Candidate causes of intermittent Akamai 403s

| Cause | Evidence | Applies to us |
|---|---|---|
| Header signature / HTTP library detection | Akamai "transparent detection" checks "incorrect header signatures and common bot-building frameworks", out-of-order headers, with risk scoring: <https://techdocs.akamai.com/cloud-security/docs/detection-methods> [docs] | `user-agent: node`, `accept-language: *`; how Akamai scores these is unknown |
| Cloud IP reputation | scraping-vendor claims (<https://dev.to/tonywangca/your-scraper-works-locally-but-returns-403-on-a-server-heres-why-4ehe>); issue 441 [third party, commercial bias] | EC2 Elastic IP |
| Cookies never returned | vendor claims about session scoring [third party] | the client keeps no cookies |
| Request rate / volume | no published limit; Akamai page above does not mention rate | bursts of up to 300+ requests on full passes |
| TLS fingerprint | suspected in issue 441 [third party] | Node's TLS differs from browsers' |

Not determinable from one request: which of these the site uses, or what triggered our ten failures. A missing
`Accept` header is not the explanation: we send one.

## 4. Congress.gov timeouts

- Observed: 14 `HTTP_RETRY_EXHAUSTED … timed out after 30000 ms` on 2026-12-26 for
  `/member/B001299/cosponsored-legislation?offset=250&limit=250`; recovered. [card]
- Documented: `limit` default 20, max 250; `offset`; no date filter or `updateDate` on member lists; 5,000 requests/h
  (live key header 20,000). No recommended page size, latency target or timeout is documented. [docs, prior research]
- No issue about this endpoint being slow at `limit=250` was found (GitHub issue search for "timeout" and
  "cosponsored-legislation", 4 results each, none matching). [live]
- <https://github.com/LibraryOfCongress/api.congress.gov/issues/505> (opened 2026-12-05): intermittent 60 to 120 s
  responses on several endpoints including `/member`, fast on Cloudflare cache HIT, slow on STALE/EXPIRED/MISS.
  A LoC collaborator reported a release as the likely cause, made adjustments, and saw under 10 s on misses by
  2026-12-21; still open. [third party]
- Our backfill measured the 250-item member lists as slow when uncached (about 120 requests in 6 min 58 s).
  [`backfill-2026-10.md` F-3]
- Code: discovery pages every tracked member's sponsored and cosponsored lists on **every** run; "any list failure
  fails the step". `createCongressGovClient` accepts a `pageSize` of 1 to 250; production uses 250. [code]
- Assessment: 30 s × 4 (about 2 min plus backoff) is comfortable for normal latency (about 0.5 s cached, a few
  seconds uncached) and too short for an episode like issue 505's. Retries of an identical URL all wait on the same
  origin miss, so more attempts add less than a longer timeout would. Whether a smaller page is faster for this URL
  is **unverified**. Why one URL failed across many hours is unexplained. [inference]

## 5. SQL for the box (read-only)

Run as `docker exec -i "$POSTGRES_CONTAINER_NAME" psql -U justus -d "$JUST_US_DATABASE" < m2-35.sql`.
Syntax checked **[live]** against the local Postgres container (0 rows there). Rows exist only since staging began.

```sql
\pset pager off
SET default_transaction_read_only = on;

\echo '== 0. coverage'
select min(started_at) as first_run, max(started_at) as last_run, count(*) as senate_runs
from ingest_runs where source = 'senate_gov' and started_at > now() - interval '30 days';

\echo '== 1. by hour of day (UTC)'
select extract(hour from started_at at time zone 'UTC')::int as utc_hour,
       count(*) as runs,
       count(*) filter (where status = 'failed') as failed,
       count(*) filter (where status = 'failed' and error like '%HTTP 403%') as http_403,
       round(100.0 * count(*) filter (where status = 'failed') / count(*), 1) as failed_pct
from ingest_runs
where source = 'senate_gov' and started_at > now() - interval '30 days'
group by 1 order by 1;

\echo '== 2. by weekday (UTC, 1=Mon)'
select extract(isodow from started_at at time zone 'UTC')::int as isodow,
       count(*) as runs,
       count(*) filter (where status = 'failed') as failed,
       count(*) filter (where status = 'failed' and error like '%HTTP 403%') as http_403,
       round(100.0 * count(*) filter (where status = 'failed') / count(*), 1) as failed_pct
from ingest_runs
where source = 'senate_gov' and started_at > now() - interval '30 days'
group by 1 order by 1;

\echo '== 3. each failure: request load and time to next success of the same scope'
select f.started_at, f.scope,
       (f.since is null) as full_pass_or_no_window,
       f.counts ->> 'fetched' as fetched_before_failure,
       substring(f.error from 'vote_(?:menu_)?[0-9_]+\.xml|cvc_member_data\.xml') as file,
       (f.error like '%HTTP 403%') as is_403,
       n.started_at as next_success,
       n.started_at - f.started_at as gap
from ingest_runs f
left join lateral (
  select s.started_at from ingest_runs s
  where s.source = f.source and s.scope = f.scope and s.status = 'succeeded' and s.started_at > f.started_at
  order by s.started_at limit 1
) n on true
where f.source = 'senate_gov' and f.status = 'failed' and f.started_at > now() - interval '30 days'
order by f.started_at;

\echo '== 4. load vs outcome per hourly invocation (rows grouped by clock hour)'
with hourly as (
  select date_trunc('hour', started_at) as hour,
         sum(case when scope like 'senate:votes:%' then coalesce((counts ->> 'fetched')::int, 0) else 0 end) as details_fetched,
         bool_or(status = 'failed' and error like '%HTTP 403%') as any_403,
         bool_or(scope like 'senate:votes:%' and since is null) as full_pass
  from ingest_runs
  where source = 'senate_gov' and started_at > now() - interval '30 days'
  group by 1
)
select full_pass,
       case when details_fetched = 0 then 'a: 0' when details_fetched <= 10 then 'b: 1-10'
            when details_fetched <= 50 then 'c: 11-50' else 'd: 51+' end as details,
       count(*) as hours, count(*) filter (where any_403) as hours_with_403
from hourly group by 1, 2 order by 1, 2;

\echo '== 5. per scope: longest stretch between successes'
select scope, max(gap) as longest_gap_between_successes, count(*) filter (where gap > interval '90 minutes') as gaps_over_90m
from (
  select scope, started_at - lag(started_at) over (partition by scope order by started_at) as gap
  from ingest_runs
  where source = 'senate_gov' and status = 'succeeded' and started_at > now() - interval '30 days'
) g group by scope order by scope;

\echo '== 6. congress_gov timeouts by hour and URL'
select date_trunc('hour', started_at) as hour, scope,
       substring(error from 'https://api\.congress\.gov/v3/[^ ?]+') as path,
       substring(error from 'offset=[0-9]+') as page_offset,
       finished_at - started_at as run_duration
from ingest_runs
where source = 'congress_gov' and status = 'failed' and error like '%timed out%'
  and started_at > now() - interval '30 days'
order by started_at;
```

Reading it:

- Rate hypothesis: 403 hours concentrate in query 4's `51+` or `full_pass` rows, and `fetched_before_failure` is large
  or clusters at one value. If 403s hit hours with 0 to 10 details (especially on the first or second request),
  volume is not the trigger.
- Time of day: queries 1 and 2. With about 10 events in 30 days, differences between hours will not be significant.
- Block length: query 3's `gap`. An hourly timer can only show "shorter than about 1 h".
- A per-request journal check also helps: whether `119-2` succeeded in the same minute that `119-1` got 403
  (compare `started_at` in query 3 with the other scope's rows).

## 6. Options

| Option | What it changes | Cost | What it does not do |
|---|---|---|---|
| (a) Retry a senate.gov 403 once after 15 min in the same run | avoids a failed unit and a skipped release when the block is short | small to medium: a per-host exception to "403 is fatal", a long wait while holding the federal lock that delays the bills step, fake-clock tests; 403 bodies are not otherwise distinguishable from a real refusal | the next hour already retries; no evidence the block clears in 15 min; repeats requests at a server that refused us |
| (b) Ask for less | lower rate (e.g. 1/s), fetch `cvc_member_data.xml` once a day or conditionally, stop polling closed 119-1 hourly, bound the recess re-fetch window | small each; slower full pass (300+ votes: about 3 min at 2/s, 6 min at 1/s) | helps only if volume or rate feeds the score. A longer `If-Modified-Since` window saves bytes, not requests |
| (c) "No Senate success in 24 h" rule | visible in `just-us-status` and the digest | small: one query, one status section, one digest line, tests; no schema change | the digest is weekly and status is on demand, so nothing is pushed |
| (d) Monitoring only, no change | nothing | zero | fails AC2 |
| (e) Identify ourselves (`User-Agent` with project URL, no e-mail) and ask the Senate webmaster for access | honest client; a route to an allow-list | one option already exists (`userAgent`); one message from Dakota | effect unknown; reports say some blocks ignore the User-Agent |

**Recommendation** (for design to accept or reject):

1. **(c)**, with the test on the latest session's own scope (not "any senate_gov success": the one-request closed
   session or the crosswalk could succeed while the live session is blocked). The scope name changes on 2027-01-03
   (120th Congress). If "within a day" must mean without anyone looking, that needs a push path the card rules out
   (e-mail); the daily QA unit failure is the closest existing signal.
2. **(e)**, plus the cheap parts of **(b)** (crosswalk file daily, no hourly 119-1 poll).
3. Not (a) until box data shows the skipped releases matter; hourly runs cannot show a block shorter than an hour.
   Flag: whether one transient 403 should fail the unit and skip the site release is a separate question from retrying.

Browser-impersonating headers or third-party proxies would be working around an access control; the card excludes
proxying, and nothing here establishes that impersonation is acceptable.

## 7. Gaps and risks

- No box data yet: correlation (AC1) is open until section 5 is run.
- No 403 was reproduced; the `Reference #` and response headers of our failures are only in `ingest_runs.error` / journal.
- The block could become permanent, as others report. Congress.gov has no Senate vote endpoint, so Senate votes
  would stop. Third parties mention Voteview and hand-saved XML; neither was evaluated. This is a launch risk (January 2027).
- A failed full pass repeats hourly (300+ requests each time), which could deepen a volume-based block.
- The Senate step's sustained failure also means a failed federal unit every hour and no hourly releases.

## 8. Live calls made

One senate.gov data request (section 3.1). Documentation fetches: senate.gov `robots.txt`, `general/XML.htm`,
`usage/internetpolicy.htm` and one guessed usage-policy URL (404); GitHub's public issue API; Akamai techdocs; the
linked third-party pages; web searches. One local loopback request for Node's default headers. No AWS or box access.

## Box results (run by the orchestrator on staging, 2026-12-28 22:20 UTC; `ingest_runs` since 2026-12-22)

```
== 0. coverage
         first_run          |         last_run          | senate_runs 
----------------------------+---------------------------+-------------
 2026-12-22 16:26:06.647+00 | 2026-12-28 22:18:11.28+00 |         447
(1 row)

== 1. by hour of day (UTC)
 utc_hour | runs | failed | http_403 | failed_pct 
----------+------+--------+----------+------------
        0 |   18 |      1 |        1 |        5.6
        1 |   18 |      0 |        0 |        0.0
        2 |   18 |      0 |        0 |        0.0
        3 |   18 |      0 |        0 |        0.0
        4 |   18 |      0 |        0 |        0.0
        5 |   18 |      0 |        0 |        0.0
        6 |   18 |      0 |        0 |        0.0
        7 |   18 |      0 |        0 |        0.0
        8 |   18 |      0 |        0 |        0.0
        9 |   18 |      0 |        0 |        0.0
       10 |   18 |      0 |        0 |        0.0
       11 |   18 |      0 |        0 |        0.0
       12 |   18 |      0 |        0 |        0.0
       13 |   18 |      0 |        0 |        0.0
       14 |   18 |      2 |        2 |       11.1
       15 |   18 |      0 |        0 |        0.0
       16 |   21 |      0 |        0 |        0.0
       17 |   18 |      0 |        0 |        0.0
       18 |   21 |      2 |        2 |        9.5
       19 |   18 |      1 |        1 |        5.6
       20 |   21 |      0 |        0 |        0.0
       21 |   21 |      2 |        2 |        9.5
       22 |   21 |      0 |        0 |        0.0
       23 |   18 |      2 |        2 |       11.1
(24 rows)

== 2. by weekday (UTC, 1=Mon)
 isodow | runs | failed | http_403 | failed_pct 
--------+------+--------+----------+------------
      1 |   69 |      0 |        0 |        0.0
      2 |   18 |      0 |        0 |        0.0
      3 |   72 |      2 |        2 |        2.8
      4 |   72 |      4 |        4 |        5.6
      5 |   72 |      2 |        2 |        2.8
      6 |   72 |      0 |        0 |        0.0
      7 |   72 |      2 |        2 |        2.8
(7 rows)

== 3. each failure: request load and time to next success of the same scope
         started_at         |        scope        | full_pass_or_no_window | fetched_before_failure |         file         | is_403 |        next_success        |     gap      
----------------------------+---------------------+------------------------+------------------------+----------------------+--------+----------------------------+--------------
 2026-12-23 23:17:58.469+00 | senate:votes:119-2  | f                      | 3                      | vote_119_2_00332.xml | t      | 2026-12-24 00:18:02.667+00 | 01:00:04.198
 2026-12-23 23:18:00.253+00 | senate:votes:119-1  | f                      | 0                      | vote_menu_119_1.xml  | t      | 2026-12-24 00:18:08.463+00 | 01:00:08.21
 2026-12-24 18:17:58.42+00  | senate:votes:119-2  | f                      | 4                      | vote_119_2_00333.xml | t      | 2026-12-24 19:17:58.312+00 | 00:59:59.892
 2026-12-24 18:18:00.622+00 | senate:votes:119-1  | f                      | 0                      | vote_menu_119_1.xml  | t      | 2026-12-24 19:18:04.101+00 | 01:00:03.479
 2026-12-24 21:18:34.668+00 | federal:identifiers | t                      | 0                      | cvc_member_data.xml  | t      | 2026-12-24 22:18:44.728+00 | 01:00:10.06
 2026-12-24 21:18:34.91+00  | senate:votes:119-2  | f                      | 0                      | vote_119_2_00329.xml | t      | 2026-12-24 22:18:45.114+00 | 01:00:10.204
 2026-12-25 00:18:00.988+00 | senate:votes:119-2  | f                      | 10                     | vote_119_2_00339.xml | t      | 2026-12-25 01:18:19.634+00 | 01:00:18.646
 2026-12-25 19:19:20.931+00 | senate:votes:119-2  | f                      | 0                      | vote_119_2_00329.xml | t      | 2026-12-25 20:17:58.298+00 | 00:58:37.367
 2026-12-27 14:17:18.519+00 | senate:votes:119-2  | f                      | 7                      | vote_119_2_00336.xml | t      | 2026-12-27 15:19:43.428+00 | 01:02:24.909
 2026-12-27 14:17:22.226+00 | senate:votes:119-1  | f                      | 0                      | vote_menu_119_1.xml  | t      | 2026-12-27 15:19:49.172+00 | 01:02:26.946
(10 rows)

== 4. load vs outcome per hourly invocation (rows grouped by clock hour)
 full_pass | details  | hours | hours_with_403 
-----------+----------+-------+----------------
 f         | a: 0     |     2 |              2
 f         | b: 1-10  |     4 |              4
 f         | c: 11-50 |   142 |              0
 t         | d: 51+   |     1 |              0
(4 rows)

== 5. per scope: longest stretch between successes
        scope        | longest_gap_between_successes | gaps_over_90m 
---------------------+-------------------------------+---------------
 federal:identifiers | 01:58:42.714                  |             3
 senate:votes:119-1  | 02:01:24.514                  |             5
 senate:votes:119-2  | 02:01:24.72                   |             8
(3 rows)

== 6. congress_gov timeouts by hour and URL
          hour          |       scope       |                                path                                | page_offset | run_duration 
------------------------+-------------------+--------------------------------------------------------------------+-------------+--------------
 2026-12-26 00:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/C001072/cosponsored-legislation | offset=3250 | 00:08:26.281
 2026-12-26 02:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/B001307/cosponsored-legislation | offset=750  | 00:04:05.757
 2026-12-26 07:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/B001299/sponsored-legislation   | offset=0    | 00:02:05.998
 2026-12-26 10:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/B001299/cosponsored-legislation | offset=750  | 00:03:19.723
 2026-12-26 11:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/B001299/cosponsored-legislation | offset=250  | 00:02:41.705
 2026-12-26 13:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/M001214/cosponsored-legislation | offset=0    | 00:17:06.841
 2026-12-26 17:00:00+00 | federal:bills:119 | https://api.congress.gov/v3/member/Y000064/cosponsored-legislation | offset=1750 | 00:18:43.774
(7 rows)

	
```

**Reading.** Every 403 fell in an hour with 0–10 detail fetches (6 of 6 such hours); none in the 142 hours with 11–50 fetches or the one full pass of 51+. Several failed on the very first request of the run (`fetched_before_failure 0`, including the menu and the crosswalk file). The blocks are therefore not rate-driven; they look like per-request bot-manager scoring of a cold client sending `user-agent: node`. Every scope recovered at the next hourly run; the longest gap between successes was about two hours.
