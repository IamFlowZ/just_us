# Schema proposal (v0.1 — 2026-09-26)

Status: **proposal, awaiting review.** Written as annotated DDL; the Drizzle schema in
`packages/db` will be generated from this once approved. Target: PostgreSQL 17.

## Design rules

1. **Surrogate keys + natural keys.** Every table has `id uuid primary key default gen_random_uuid()`. Bill pages use the natural key path `(level, session, type, number)` (M2-07).
   Every ingested entity also has a unique **stable source key** (`source`, `source_id`) used by
   `insert … on conflict (source, source_id) do update`. Internal ids never appear in URLs; `slug` does.
2. **Two kinds of idempotency.** Root entities (legislators, bills, votes) are *upserted* by source key.
   Child collections (sponsorships, actions, versions, vote positions) are *replaced as a set* inside
   the parent's transaction, keyed by a deterministic `source_key` or `sequence`. Children missing from the new set are
   marked `removed_at` (rule 6) and restored in place if they reappear, so withdrawals and corrections
   keep their history.
3. **Keep the raw payload.** Ingested roots keep the last source payload in `raw jsonb` so mappings can be
   re-run without re-fetching. Indiana scale makes this cheap (low thousands of rows per session).
4. **Closed vocabularies are Postgres enums; open ones are text.** Level, chamber, vote option, review
   status, subscriber/send status are enums. Party, sponsorship role, action classification stay text
   because the sources' vocabularies differ and drift.
5. **Time is explicit.** `timestamptz` for instants, `date` for legislative dates (sources are often
   date-only). Root entities carry `created_at`/`updated_at`; set-replaced children (actions,
   sponsorships, versions, vote positions, subscriber_districts) and append-only rows
   (sends, tokens, summaries, ingest_runs) carry only what the DDL below shows. Ingested roots carry
   `source_updated_at` for change detection and `--since` watermarks.
6. **Soft deletes.** Nothing ingested or user-supplied is hard-deleted while keeping it is an option
   (Dakota, 2026-09-27). `bill_actions`, `bill_versions`, `sponsorships`, `vote_positions`, `votes`,
   `terms`, and `subscriber_districts` carry `removed_at timestamptz` (M1-10); a reappearing row is
   restored, not re-created. Readers filter with `notRemoved(table)` for every removable table on the
   join path, so a row under a removed parent is hidden too. Permitted hard deletes: expired magic-link
   tokens, subscribers who never confirmed (after 7 days; stopped ones are kept, M4-01), account-deletion
   requests, test databases, raw access-log files once folded (M2-25).
7. **Privacy by schema.** Subscribers link to district rows. There is no column for address, ZIP,
   coordinates, or IP. If a field for those is ever proposed it needs its own card and consent copy.

## Enums

```sql
create type government_level as enum ('federal', 'state');
create type chamber          as enum ('house', 'senate');
create type source_system    as enum ('congress_gov', 'house_clerk', 'senate_gov', 'openstates',
                                      'congress_legislators', 'census_geocoder', 'access_log', 'manual');  -- access_log: M2-25 page-view folds
create type vote_option      as enum ('yes', 'no', 'present', 'not_voting', 'excused', 'other');
create type summary_generator as enum ('llm', 'crs', 'lsa', 'human');
create type review_status    as enum ('unreviewed', 'auto_approved', 'pending_review', 'approved', 'rejected');
create type subscriber_status as enum ('pending', 'active', 'unsubscribed', 'bounced', 'complained');
create type token_purpose    as enum ('confirm', 'manage');
create type digest_cadence   as enum ('weekly', 'monthly');
create type issue_status     as enum ('draft', 'sending', 'sent', 'skipped');
create type send_status      as enum ('queued', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'unknown', 'skipped');
                                      -- 'unknown' (M4-02): claimed, and no certain answer from the provider; never sent again
create type run_status       as enum ('running', 'succeeded', 'failed');
create type term_date_source as enum ('derived', 'published');   -- M2-17
```

## Entity overview

```
districts ──< terms >── legislators ──< legislator_identifiers
    │                        │
    │                        ├──< sponsorships >── bills ──< bill_actions
    │                        │                       │
    │                        │                       ├──< bill_versions ──< summaries
    │                        │                       │
    │                        └──< vote_positions >── votes ─────────────< summaries
    │                                                 │
    │                              legislative_sessions ──< bills, votes
    │
subscribers ──< subscriber_districts
    ├──< magic_link_tokens
    └──< sends >── digest_issues
ingest_runs (operational)
```

## People and places

```sql
create table legislators (
  id                 uuid primary key default gen_random_uuid(),
  level              government_level not null,
  source             source_system not null,          -- congress_gov | openstates
  source_id          text not null,                   -- bioguideId | ocd-person/<uuid>
  slug               text not null unique,            -- 'todd-young', 'andre-carson'
  display_name       text not null,
  given_name         text,
  family_name        text,
  party              text,                            -- normalized: 'Republican' | 'Democratic' | 'Independent' | ...
  image_url          text,
  website_url        text,
  email              text,                            -- state legislators publish these; federal do not
  is_active          boolean not null default false,  -- has a current term; maintained by ingest
  source_url         text,
  source_updated_at  timestamptz,
  raw                jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (source, source_id)
);

-- Cross-source identity. Needed because senate.gov votes use LIS ids, not bioguide ids,
-- and because the same person can appear in Open States (state) and Congress.gov (federal).
-- Primary LIS↔bioguide source: senate.gov's own cvc_member_data.xml (daily); secondary: congress-legislators.
create table legislator_identifiers (
  legislator_id  uuid not null references legislators(id) on delete cascade,
  scheme         text not null,   -- 'bioguide' | 'lis' | 'govtrack' | 'opensecrets' | 'fec' | 'wikidata'
                                  -- | 'openstates' | 'iga' | 'thomas' | 'votesmart' | 'ballotpedia'
  value          text not null,
  primary key (legislator_id, scheme),
  unique (scheme, value)
);

create table districts (
  id            uuid primary key default gen_random_uuid(),
  level         government_level not null,
  chamber       chamber not null,
  state         char(2) not null,                -- 'IN' for MVP; kept for later states
  number        integer,                         -- null for the statewide US Senate "district"
  code          text not null,                   -- 'IN-CD-07' | 'IN-US-SEN' | 'IN-SD-07' | 'IN-HD-100'
  census_geoid  text,                            -- '1807' (CD), '18007' (SLDU), '18100' (SLDL); null for US Senate
  name          text not null,                   -- "Indiana's 7th congressional district", "Senate District 7"
  cycle         text not null default '2022',    -- first election year the map was used; bumps on redistricting
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (code, cycle),
  unique nulls not distinct (level, chamber, state, number, cycle)
);

-- A legislator holding a seat over a time range. Resolves "who represents district X on date D",
-- survives the January 2027 turnover, and attributes historical votes to the right seat.
create table terms (
  id             uuid primary key default gen_random_uuid(),
  legislator_id  uuid not null references legislators(id) on delete cascade,
  district_id    uuid not null references districts(id),
  chamber        chamber not null,
  party          text,                           -- party during this term (people switch)
  start_on       date not null,                  -- first day in office (inclusive)
  end_on         date,                           -- LAST day in office (inclusive); null = current.
                                                 -- A successor starting 2027-01-03 means end_on 2027-01-02.
                                                 -- "Current on D" ⇔ start_on ≤ D and (end_on is null or D ≤ end_on).
  source_ref     text,                           -- 'congress:119' | 'openstates:current_role' | 'congress_legislators'
  start_source   term_date_source not null default 'derived',  -- M2-17: 'published' when a source states the day
                                                 -- (Indiana: openstates/people YAML at a pinned commit); federal terms
                                                 -- are computed from term years and stay 'derived'
  end_source     term_date_source not null default 'derived',  -- describes end_on; an open term is 'derived'
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (legislator_id, district_id, start_on),
  check (end_on is not null or end_source = 'derived')   -- terms_open_end_derived (M2-17)
);
create index terms_current_idx on terms (district_id) where end_on is null;
```

## Legislation

```sql
create table legislative_sessions (
  id           uuid primary key default gen_random_uuid(),
  level        government_level not null,
  identifier   text not null,      -- federal: '119'; state: Open States session identifier, e.g. '2026'
  name         text not null,      -- '119th Congress' | '2026 Regular Session'
  classification text not null default 'regular',   -- 'regular' | 'special'
  start_on     date,                                 -- seed-owned where the seed has the row (human-verified, git-tracked);
  end_on       date,                                 -- Indiana ingest fills nulls only and keeps Open States' dates in raw;
                                                     -- federal ingest re-asserts the computed 20th-Amendment dates (M1-09 A16).
  is_active    boolean not null default false,       -- Open States marks the current session; discovered at runtime.
                                                     -- Seed cutover (M2-12): inserting a seeded active row demotes the level's others.
  source_updated_at timestamptz,
  raw          jsonb,                                -- includes Open States bulk download URLs
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (level, identifier)
);

create table bills (
  id                 uuid primary key default gen_random_uuid(),
  level              government_level not null,
  source             source_system not null,
  source_id          text not null,               -- federal: '119-hr-1234'; state: 'ocd-bill/<uuid>'
  session_id         uuid not null references legislative_sessions(id),
  chamber            chamber not null,            -- chamber of origin
  bill_type          text not null,               -- 'hr','s','hjres','sjres','hconres','sconres','hres','sres'
                                                  -- | 'hb','sb','hjr','sjr','hcr','scr','hr','sr' (Indiana)
  number             integer not null,
  identifier         text not null,               -- display: 'H.R. 1234' | 'HB 1001'
  slug               text not null unique,        -- 'hr-1234-119' | 'hb-1001-2026'
  title              text not null,
  official_title     text,
  policy_area        text,                        -- federal CRS policy area; null for Indiana
  subjects           text[] not null default '{}',
  introduced_on      date,
  latest_action_on   date,
  latest_action_text text,
  status             text,                        -- normalized later: introduced | in_committee | passed_origin
                                                  -- | passed_both | enacted | vetoed | failed | dead
  significance       smallint,                    -- 0–100, rubric TBD (rules first, LLM/human later)
  significance_source text,                       -- 'rule' | 'llm' | 'human'
  detail_fetched_at  timestamptz,                 -- null = row came from a list endpoint only (see "hydration")
  source_url         text,
  source_updated_at  timestamptz,
  raw                jsonb,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (source, source_id)
);
create index bills_session_idx on bills (session_id, latest_action_on desc);
create index bills_source_updated_idx on bills (source_updated_at);

-- Not in the original list; needed for "what happened" and for digest significance rules.
create table bill_actions (
  id             uuid primary key default gen_random_uuid(),
  bill_id        uuid not null references bills(id) on delete cascade,
  sequence       integer not null,               -- source order within the bill
  acted_on       date not null,
  acted_at       timestamptz,                    -- federal actions sometimes carry a time
  chamber        chamber,
  description    text not null,
  classification text[] not null default '{}',   -- Open States classes ('passage','reading-3',…) or mapped federal actionCode
  source_key     text not null,                  -- deterministic per source (order, or hash of date+code+text)
  raw            jsonb,
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  unique (bill_id, source_key)
);
create index bill_actions_date_idx on bill_actions (acted_on);

create table bill_versions (
  id              uuid primary key default gen_random_uuid(),
  bill_id         uuid not null references bills(id) on delete cascade,
  sequence        integer not null,
  source_key      text not null,                 -- federal: version code from the BILLS package id ('ih','eh','enr')
                                                 -- state: Open States version note + date
  name            text not null,                 -- 'Introduced in House' | 'Engrossed House Bill'
  published_on    date,
  links           jsonb not null default '[]',   -- [{ media_type, url }]
  text_url        text,                          -- preferred machine-readable text (GovInfo htm/xml, or PDF)
  text_content    text,                          -- fetched on demand for summarization
  text_sha256     text,
  text_fetched_at timestamptz,
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (bill_id, source_key)
);

create table sponsorships (
  id                    uuid primary key default gen_random_uuid(),
  bill_id               uuid not null references bills(id) on delete cascade,
  legislator_id         uuid references legislators(id),  -- null when the source gives a name we can't resolve
  sponsor_name          text not null,                    -- as printed by the source
  role                  text not null,                    -- federal: 'sponsor' | 'cosponsor'
                                                          -- Indiana: 'author' | 'coauthor' | 'sponsor' | 'cosponsor'
  is_primary            boolean not null,
  chamber               chamber,                          -- Indiana roles are chamber-specific
  sponsored_on          date,                             -- federal cosponsors carry a date; Indiana usually not
  withdrawn_on          date,
  is_original_cosponsor boolean,
  source_key            text not null,
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  unique (bill_id, source_key)
);
create index sponsorships_legislator_idx on sponsorships (legislator_id, sponsored_on desc);
```

## Votes

```sql
create table votes (
  id                   uuid primary key default gen_random_uuid(),
  level                government_level not null,
  chamber              chamber not null,
  source               source_system not null,   -- congress_gov | house_clerk | senate_gov | openstates
  source_id            text not null,            -- House '119-2-123' | Senate '119-2-00123'
                                                  -- | Indiana natural key 'in:{session}:{chamber}:rc:{n}' (hash fallback when no roll-call number)
  session_id           uuid not null references legislative_sessions(id),
  bill_id              uuid references bills(id),  -- NULL is legitimate: nominations, cloture, motions, amendments
  roll_call_number     integer,
  congress_session     smallint,                  -- federal 1 | 2
  voted_on             date not null,
  voted_at             timestamptz,               -- when the source gives a time
  question             text not null,             -- source wording: 'On Passage' | 'On the Cloture Motion'
                                                  -- | 'HB 1065 - Niemeyer - 3rd Reading'
  motion_kind          text,                      -- normalized: passage | amendment | cloture | concurrence | conference_report
                                                  -- | nomination | procedural | other (parsed from motion text; Indiana gives no
                                                  -- classification, so third reading → passage, 2nd-reading roll calls → amendment)
  description          text,
  motion_classification text[] not null default '{}',
  result               text not null,             -- source wording: 'Passed', 'Agreed to', 'Confirmed', …
  passed               boolean,
  majority_requirement text,                      -- '1/2', '3/5', 'constitutional majority'
  yes_count            integer not null default 0,
  no_count             integer not null default 0,
  present_count        integer not null default 0,
  not_voting_count     integer not null default 0,
  document_type        text,                      -- primary document: 'S.', 'H.R.', 'PN', 'S.J.Res.' …
  document_number      text,
  documents            jsonb not null default '[]', -- all documents: [{ type, number, title }]; Senate en bloc
                                                  -- votes carry dozens (74 seen on one 2026 nomination vote)
  amendment_number     text,                      -- amendment votes: bill is in amendment_to_document_number
  significance         smallint,
  significance_source  text,
  source_url           text,
  source_updated_at    timestamptz,               -- Senate modify_date (lags the vote by weeks; see research)
  content_sha256       text,                      -- hash of the source document; cheap change detection
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  raw                  jsonb,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (source, source_id)
);
create index votes_bill_idx on votes (bill_id);
create index votes_date_idx on votes (voted_on desc);

create table vote_positions (
  id             uuid primary key default gen_random_uuid(),
  vote_id        uuid not null references votes(id) on delete cascade,
  legislator_id  uuid references legislators(id),  -- null when the voter could not be resolved (reported by QA)
  voter_key      text not null,                    -- bioguide id | LIS id | Open States person id | name fallback (also when the chamber rule rejects the upstream id, M2-14)
  voter_name     text not null,
  option         vote_option not null,
  raw_option     text not null,                    -- 'Yea' | 'Nay' | 'Not Voting' | 'Excused' …
  party          text,
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  unique (vote_id, voter_key)
);
create index vote_positions_legislator_idx on vote_positions (legislator_id, vote_id);
```

## Summaries

Indiana: at most one current `lsa` row per bill, on its latest live version (M2-11); older digests stay as
non-current rows linked by `supersedes_id`.

```sql
create table summaries (
  id               uuid primary key default gen_random_uuid(),
  bill_version_id  uuid references bill_versions(id) on delete cascade,
  vote_id          uuid references votes(id) on delete cascade,
  generator        summary_generator not null,     -- llm | crs (Congressional Research Service text)
                                                   -- | lsa (Indiana Legislative Services Agency digest) | human
  headline         text not null,
  body_markdown    text not null,                  -- rendered plain-English summary
  structured       jsonb not null,                 -- the model's structured output (effects, who is affected, …)
  schema_version   smallint not null default 1,
  model            text,                           -- e.g. 'claude-sonnet-5'
  prompt_version   text,                           -- git-tracked prompt template version
  input_sha256     text not null,                  -- hash(prompt_version + source text) → the cache key
  input_tokens     integer,
  output_tokens    integer,
  generated_at     timestamptz not null default now(),
  review_status    review_status not null default 'unreviewed',
  reviewed_by      text,
  reviewed_at      timestamptz,
  review_note      text,
  supersedes_id    uuid references summaries(id),  -- human edits create a new row pointing at the old one
  is_current       boolean not null default true,
  created_at       timestamptz not null default now(),
  check (num_nonnulls(bill_version_id, vote_id) = 1)
);
-- generate once: same input + same prompt + same model = same row
create unique index summaries_cache_idx
  on summaries (bill_version_id, model, prompt_version, input_sha256) where bill_version_id is not null;
-- official text (crs, lsa): one row per (version, generator, text)
create unique index summaries_official_idx
  on summaries (bill_version_id, generator, input_sha256) where model is null and bill_version_id is not null;
create unique index summaries_current_bv_idx on summaries (bill_version_id) where is_current and bill_version_id is not null;
create unique index summaries_current_vote_idx on summaries (vote_id) where is_current and vote_id is not null;
create index summaries_review_queue_idx on summaries (review_status, generated_at) where review_status = 'pending_review';
```

## Subscribers and delivery

```sql
create table subscribers (
  id                    uuid primary key default gen_random_uuid(),
  email                 text not null,
  status                subscriber_status not null default 'pending',
  confirmed_at          timestamptz,
  unsubscribed_at       timestamptz,
  unsubscribe_token     text not null unique,     -- random, for RFC 8058 one-click unsubscribe
  districts_resolved_at timestamptz,
  district_cycle        text,                     -- which map the resolution used; mismatch ⇒ ask to re-enter address
  geocode_match_type    text,                     -- 'exact' | 'non_exact' — quality signal, not location
  suppression_reason    text,                     -- M4-02: Postmark's word for why it stopped delivering ('HardBounce', …);
                                                  -- null: nothing at Postmark stopped it (or our own link did)
  suppressed_at         timestamptz,              -- M4-02: when, by Postmark's clock; with a null reason, when the recipient
                                                  -- lifted the last one: an older unsubscribe webhook is then ignored
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create unique index subscribers_email_idx on subscribers (lower(email));

-- Resolved representation, never the address. Exactly four rows per Indiana subscriber:
-- US House district, US Senate (statewide), state senate district, state house district.
create table subscriber_districts (
  subscriber_id uuid not null references subscribers(id) on delete cascade,
  district_id   uuid not null references districts(id),
  removed_at     timestamptz,                   -- rule 6: set when the row vanishes from its source or set; null = live
  primary key (subscriber_id, district_id)
);

create table magic_link_tokens (
  id            uuid primary key default gen_random_uuid(),
  subscriber_id uuid not null references subscribers(id) on delete cascade,
  token_hash    text not null unique,             -- sha256 of the token; the token itself is only in the email
  purpose       token_purpose not null,
  expires_at    timestamptz not null,
  used_at       timestamptz,
  district_ids   uuid[],                          -- M4-02: the districts a confirmation will subscribe to; no foreign key
  district_cycle text,                            -- M4-02: the map they were resolved on
  created_at    timestamptz not null default now(),
  constraint magic_link_tokens_confirm_has_districts check (   -- a 'confirm' token carries exactly four districts
    purpose <> 'confirm'
    or (district_ids is not null and cardinality(district_ids) = 4 and district_cycle is not null))
);

create table digest_issues (
  id           uuid primary key default gen_random_uuid(),
  cadence      digest_cadence not null,
  period_start date not null,
  period_end   date not null,
  status       issue_status not null default 'draft',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (cadence, period_start)
);

create table sends (
  id                  uuid primary key default gen_random_uuid(),
  issue_id            uuid not null references digest_issues(id),
  subscriber_id       uuid not null references subscribers(id) on delete cascade,
  status              send_status not null default 'queued',
  skip_reason         text,                       -- 'nothing_significant' | 'unconfirmed' | …
  provider            text,                       -- 'postmark' | 'resend'
  provider_message_id text,
  content_sha256      text,
  queued_at           timestamptz not null default now(),
  claimed_at          timestamptz,                -- M4-02: when a run last took the row to send it; set on every 'unknown' row,
                                                  -- and what the daily reconcile measures its settle window from
  sent_at             timestamptz,
  delivered_at        timestamptz,
  error               text,
  unique (issue_id, subscriber_id)                -- the never-double-send guarantee
);
```

## Operations

```sql
create table ingest_runs (
  id          uuid primary key default gen_random_uuid(),
  source      source_system not null,
  scope       text not null,          -- 'federal:members:119' | 'federal:bills:119' | 'senate:votes:119-2' | 'indiana:bills:2026'
                                      -- scopes are matched exactly; a family prefix always ends in ':' ('federal:', 'indiana:') (M1-09 A22)
  since       timestamptz,            -- the --since actually used
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  status      run_status not null default 'running',
  counts      jsonb not null default '{}',   -- { fetched, inserted, updated, unchanged, restored, removed, skipped, failed,
                                      --   failedByKind?, holdsExpired?, votesMoved? (M1-08; written only when non-zero),
                                      --   apiRequests, apiRequestsLastUtcDay, apiRequestsOnLastUtcDay (M1-12 request meter;
                                      --   legacy apiRequestsAfterStartDay is read, no longer written),
                                      --   holdsExpiredOldestAt? (M1-12; written only with holdsExpired),
                                      --   positionsChamberCorrected?, positionsChamberUnattributed? (M2-14, indiana:bills; mapping-level,
                                      --   re-reported every run while upstream stays wrong),
                                      --   indiana:term-history (M2-17): filesListed, startsConfirmed, startsRedated, startsUnpublished,
                                      --   endsPublished, endsLaterThanObserved, termsWithoutPublishedRole, termsAmbiguous,
                                      --   legislatorsWithoutTerms, legislatorsMissingFromSource, and sourceCommit (the pinned
                                      --   openstates/people commit, a string),
                                      --   latestActionsCorrected? (M2-18; bills whose latest_action_* the loader's SQL re-check rewrote;
                                      --   non-zero means the mapper and SQL rules disagree), rejectedUrls? (M2-18; source URLs refused
                                      --   and nulled, dropped or skipped); both written only when non-zero }
  watermark   timestamptz,            -- max source_updated_at seen; next run's default --since
  source_modified_at timestamptz,   -- M1-08 (migration 0002): the source's own freshness stamp for the run — the Senate menu's
                                    -- Last-Modified, Open States' latest_bill_update — so staleness checks compare like with like
  error       text
);
create index ingest_runs_scope_idx on ingest_runs (scope, started_at desc);
```

### Page views (M2-25)

`page_views_daily (day date, page_type, page_path, status_class, referrer_host, view_count)` keyed on the first five
columns, and `page_view_log_files (file_name, line_count, folded_at)` as the per-file fold ledger. Both private (no web
grant). Filled by the daily fold of the filtered Caddy access log; `ingest_runs.source = 'access_log'`, which the
freshness, rebuild and QA readers skip. Full DDL in `docs/design/M2-25-page-view-counts-from-filtered-access-log.md`.

## Roles (M2-04)

Two Postgres group roles besides the owner, each with one login role. `justus_web_reader` is a `NOLOGIN` group role created by migration 0004 with
`USAGE` on `public`, `SELECT` on every public table (default privileges cover tables added later) and an explicit `REVOKE`
on the private ones: `subscribers`, `subscriber_districts`, `magic_link_tokens`, `digest_issues`, `sends`, `page_views_daily`, `page_view_log_files` (M2-25). The
public/private classification lives in `packages/db/src/schema/table-access.ts` (`TABLE_ACCESS`); a unit test fails
when a schema table is unclassified, and the migration's REVOKE list must match the private keys. `justus_web` is the
login role the web build connects through (`WEB_DATABASE_URL`); `just web-role` creates or updates it as a member of the
group, never in a migration, so no password lives in the repo. The build asserts at startup that its role cannot write.
Roles are cluster-wide; grants are per database, so every database the web reads is migrated and gets its own
`just web-role` run.

`justus_subscriber_writer` (M4-02) is a `NOLOGIN` group role created by migration 0007 with `USAGE` on `public` and
`SELECT`, `INSERT` and `UPDATE` on `subscribers`, `subscriber_districts` and `magic_link_tokens`, and nothing else
(`SUBSCRIBER_WRITER_TABLES` in `table-access.ts`; a test compares them). It has no `DELETE`: the purge and the account
deletion run as the owner. `justus_subscriber` is the login role the web server's webhook and subscribe routes connect
through (`SUBSCRIBE_DATABASE_URL`); `just subscribe-role` creates or updates it. The server checks each right separately
when it first connects, and refuses a role with one too few or one too many.

## Loader contract (settled in the M1-02 review, 2026-09-27)

Every loader takes a required `managedColumns` list. On conflict only those columns are overwritten
from the incoming row; anything not listed keeps its stored value ("omitted = untouched"). The
loader sets `updated_at` itself and skips rows whose managed columns are unchanged (no write, no
`updated_at` bump). `managedColumns: []` means insert-if-absent. Signatures:

```ts
upsertBySourceKey(executor, table, rows, { managedColumns, maxRowsPerStatement? })
  : Promise<readonly { id; source; sourceId; outcome: 'inserted' | 'updated' | 'unchanged' }[]>
replaceChildSet(executor, { table, parentColumn, childKeyColumn, parentId, rows, managedColumns, maxRowsPerStatement? })
  : Promise<{ rows: readonly { id; childKey; outcome }[]; removedCount; restoredCount }>
upsertByNaturalKey(executor, table, rows, { conflictTarget: [col, ...cols], managedColumns, maxRowsPerStatement? })
  : Promise<{ inserted; updated; unchanged; restored }>   // counts only: tables like legislator_identifiers have no id
markRowsRemoved(executor, { table, scope, keyColumn, keepKeys }): Promise<{ removedKeys }>  // the only writer of removed_at;
  // `scope` must include a foreign-key column (a parent), and every `keepKeys` element must be a non-empty string
notRemoved(table): SQL   // read predicate; apply to every removable table on the join path
```

Soft deletes (M1-10): `replaceChildSet` marks stale rows `removed_at = now()` (only while null) via
`markRowsRemoved(executor, { table, scope, keyColumn, keepKeys })`, restores reappearing rows in place
(`removed_at = null`, insert-only mode too) and returns `{ rows, removedCount, restoredCount }`.
`upsertBySourceKey` and `upsertByNaturalKey` restore as well; `upsertByNaturalKey` returns
`{ inserted, updated, unchanged, restored }`. `removed_at` is loader-owned and may not appear in
`managedColumns`. Outcomes: `UPSERT_OUTCOMES = inserted | updated | unchanged | restored`;
`LOAD_OUTCOMES` adds `removed`. The QA removals report splits `terms` into vanished and superseded (a removed
`openstates:current_role` term with a live sibling of the same legislator, district and chamber; M2-17). Readers use `notRemoved(table)` (also exported: `isRemovableTable`,
`listRemovableTables`); tests can wrap a scope in `withDeletesForbidden`. Removable tables:
bill_actions, bill_versions, sponsorships, vote_positions, votes, terms, subscriber_districts.

Concurrency: every loader sorts rows by conflict key before writing so concurrent writers acquire row
locks in the same order; `replaceChildSet` additionally takes `pg_advisory_xact_lock` on
(table, parent id) because its stale-row UPDATE can otherwise cross-lock with a concurrent run for the same
parent. The loaders take no lock beyond the child-set lock. A caller that can run concurrently with another
writer of the same keys either serializes the writers or retries the whole enclosing transaction on
SQLSTATE 40P01/40001. `ingest federal` holds a run-level advisory lock for its whole run. `ingest indiana`
holds one too (M1-13 R1: key 0x4a55_0106, a single bigint separate from the two-key per-bill lock; a second
run fails fast with `IngestAlreadyRunningError`, exit 1; dry runs take no lock; `abandonStaleRuns` sweeps the
`indiana:` scope family under it), plus a per-bill transaction lock. The guarantees
assume READ COMMITTED, Postgres's default: under REPEATABLE READ or SERIALIZABLE a statement's snapshot
can predate the lock wait, so a concurrent replacement's rows can stay live beside this one's.
`conflictTarget` must list columns in the constraint's order (documented, not enforced).

Row locks (M1-09): on conflict, Postgres locks the existing row in the strength the SET list implies, whether or
not the update's WHERE then skips the row: FOR NO KEY UPDATE when no assigned column belongs to a primary key or
a unique constraint or index, FOR UPDATE otherwise. FOR UPDATE blocks the FOR KEY SHARE that a foreign-key
check takes when another transaction inserts a child of that row. Insert-only calls assign `updated_at`
(or another non-key column) as their never-executed placeholder, so they take FOR NO KEY UPDATE.
Managing a key column, such as `slug` or a district's seat columns, takes FOR UPDATE on every conflicting
row until the transaction ends.

PG 18 note (A6, noted 2026-10-03, applied 2026-12-08): PostgreSQL 18 adds `RETURNING old.*, new.*` to
`insert … on conflict do update`. When the project moves off PostgreSQL 17 (docker-compose.yml), outcome
detection should switch to it: `old.id is null` replaces `xmax = 0` (inserted), and `old.removed_at is not null`
replaces the three pre-write reads of removed keys (`selectRemovedSourceKeys`, `selectRemovedNaturalKeys`,
`selectRemovedChildKeys`), making `restored` exact without serialized writers and saving one round trip per call or
chunk. Rows the conflict guard skips are still not returned, so the follow-up SELECT for unchanged rows stays. See
`TODO(PG18)` in `loaders/upsert-outcome.ts`.

## Notes on specific decisions

### Transactions and the latest action (M2-18)

Every transaction goes through `withTransaction(executor, body, config?)`: the body's error is re-thrown unchanged,
or as the `cause` of `TransactionRollbackFailedError` when the rollback also fails; `config` is top-level only. A run's
lock connection losing its backend fails the run with `INGEST_RUN_LOCK_LOST`. `recomputeLatestActions(executor,
{ tieBreak, scope })` and `readLatestActionDrift(executor, { tieBreak, scope, exampleLimit })` share one SQL rule; the
loaders run the recompute after `replaceChildSet(bill_actions)`. Latest action: newest live `acted_on`; same-day ties
by `sequence`, highest for `openstates` (upstream order), lowest for `congress_gov` (the list is newest first, which
reproduces the API's `latestAction`); then lowest `source_key` by code point. A bill with no live action keeps what
its mapper wrote. Stored URLs are absolute http(s) only; anything else is refused at ingest and counted.

### Writing legislators, identifiers and terms (M1-09 A17)

What M1-04, M1-05 and M1-06 already do, recorded as the rule for later ingest cards.

1. **All or nothing per legislator.** A legislator's row, its identifiers and its terms from one load are written
   in one transaction: one per member (M1-04) or one per roster (M1-06). A reader never sees a legislator without
   the identifiers and terms of the same load, and a failure leaves the previous state whole. Deactivation
   (`is_active = false`) and closing that legislator's open terms share one transaction too. Legislators are
   never deleted.
2. **Identifiers are upserted, never removed.** Writes go through
   `upsertByNaturalKey(legislator_identifiers, { conflictTarget: [legislatorId, scheme], managedColumns:
   ['value'] })`. The table has no `removed_at`, and no writer deletes from it. A `(scheme, value)` held by another
   legislator is never moved silently. The writer either fails the item (M1-04 `assertIdentifiersFree`) or plans
   around the pair and counts it `failed` with kind `identifier-conflict` (M1-05). The unique violation is never
   used as control flow.
3. **Terms are reconciled within the writer's own source.** `terms` is removable. A writer marks only its own
   rows, with `markRowsRemoved` scoped by `terms.legislatorId` (the required foreign-key column) and
   `terms.sourceRef` (its source, e.g. `congress:119`, `openstates:current_role`). Then it upserts the kept terms on
   `(legislator_id, district_id, start_on)`, which restores a returning term with the same id. A seat that ends
   is closed with `end_on`. Removal is only for terms that vanished from their source (corrections).
4. **Serialization.** Writers of the same legislators run under one run-level advisory lock. The federal members
   step and the crosswalk both write federal identifiers, and both run inside `ingest federal`'s single lock, so
   they never interleave. Indiana's people step gets the same protection from M1-13's R1. Until then it relies on
   its single roster transaction.
5. **Published dates (M2-17).** `ingest indiana-term-history` re-dates `openstates:current_role` terms from the
   openstates/people YAML at a pinned commit. A changed `start_on` is a correction: in the legislator's transaction,
   `markRowsRemoved` scoped by `(legislator_id, source_ref)` marks the derived row, and the published row is upserted on
   `(legislator_id, district_id, start_on)`. That upsert restores an earlier published row with the same key. A published
   end is taken only when it is not later than the stored end. The daily people step never re-dates an open term and
   never writes `start_source`; it writes `end_source = 'derived'` with every term it opens.

### Other decisions

- **Bill hydration.** Per-member "sponsored/cosponsored legislation" endpoints give enough to create a
  bill row (title, type, number, introduced date, latest action) without a detail call. `detail_fetched_at`
  distinguishes those partial rows; hydration (detail, actions, versions, summaries) runs as a separate
  step prioritized by significance and recency, which keeps federal backfill inside rate limits.
- **Votes without bills.** Roughly half of Senate roll calls are nominations, cloture, or motions.
  `votes.bill_id` is nullable and `question`/`document_*` carry what the vote was about.
- **Legislators are never deleted.** Open States `/people` returns only current members and Indiana's
  roster turns over on Nov 4, 2026. Ingest marks missing people `is_active = false` and closes their
  `terms`; their sponsorships and vote positions stay attached.
- **Open States vote ids.** Sub-object UUIDs regenerate on change, so `votes.source_id` for Indiana
  needs a natural-key fallback (bill, chamber, date, motion text) to avoid duplicates. Decided in M1-06.
- **Unresolved voters and sponsors.** `legislator_id` is nullable on `vote_positions` and `sponsorships`
  with the source name preserved; a `just qa` report lists unresolved rows so matching can be fixed
  without re-ingesting.
- **Summaries are immutable rows.** Human edits create a new row (`generator = 'human'`,
  `supersedes_id`) and flip `is_current`, preserving an audit trail of what the model said.
- **Redistricting.** Because we hold no addresses, we cannot re-resolve subscribers when maps change.
  `districts.cycle` + `subscribers.district_cycle` let us detect staleness and email a re-confirmation
  request. Indiana's next scheduled redistricting is 2031; the Dec 2025 mid-decade attempt failed.
- **Deferred.** Committees, amendments-as-entities, per-legislator digest blocks cache, full-text search
  indexes (add `tsvector` columns when the web package needs them).
