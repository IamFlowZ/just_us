# M2-26 design: weekly operator digest

Date: 2026-12-28. Card: `kanban/cards/M2-26-weekly-operator-digest.md`. Research:
`docs/research/M2-26-weekly-operator-digest.md` (cited as R§n). Builds on `M2-10-deploy-slice-staging.md` and on
M2-25, whose table does not exist yet; what this design assumes about it is in §4.5.

Statements marked **[unverified]** were not observed and have a rollout step that settles them.

## 1. Context and scope

Every Monday at 07:00 Indianapolis time the box e-mails the operator a plain-text account of the previous Monday to
Sunday: lookups by outcome, top pages and referrer hosts, ingest runs, QA status, releases, dumps, disk and memory, and
the unit-failure alerts since the last digest.

The work is split by what each side can reach (R§1):

```
host, root (bash)                         jobs container, uid 1000 (TypeScript)      host, root (bash)
just-us-digest                            ingest operator-digest                     just-us-operator-mail
  capture journal, S3 listing, df, free → parse captures + read database + QA     →  aws sesv2 send-email
  into /run/just-us/digest.XXXXXX/in      write out/subject.txt, out/digest.txt      (recipient known only here)
```

The container never learns the recipient. The host never interprets the data: it stores raw command output, and all
parsing, counting and redaction is tested TypeScript.

**Non-goals**

- The resident digest (M4). **This card does not decide its provider, and nothing here is reusable evidence for that
  decision.** Postmark or Resend stays open. The `just-us.fyi` SES identity exists only for this one operator message.
- Immediate alert e-mails. A failure is still journal-only until the next digest (§5.3).
- HTML mail, tracking, attachments, trends against earlier weeks, new tables, stored QA reports.
- SES production access, bounce handling, a custom MAIL FROM domain.

## 2. Module layout

New:

```
deploy/bin/just-us-digest                 collect → render (container) → send → record; --dry-run, --force
deploy/bin/just-us-operator-mail          the sender: <subject-file> <body-file>; the only file that knows SES
deploy/bin/just-us-set-digest-recipient   prompts for the address, writes DIGEST_TO / DIGEST_FROM to host.env
deploy/systemd/just-us-digest.service     oneshot, OnFailure like every unit
deploy/systemd/just-us-digest.timer       Monday 07:00 America/Indiana/Indianapolis

packages/ingest/src/commands/operator-digest.ts        CLI: options, wiring, exit codes
packages/ingest/src/operator-digest/
  digest-model.ts                 OperatorDigest and its sections (data only)
  digest-text.ts                  DigestText brand; every free-text sanitiser
  lookup-outcome-groups.ts        outcome word → group
  journal-lines.ts                journalctl -o json → { at, record }
  digest-window.ts                window.json schema
  sections/lookups.ts             pure: journal records → LookupSection
  sections/page-views.ts          pure summary + the SQL reader
  sections/ingest-runs.ts         pure summary + the SQL reader
  sections/releases.ts            pure: journal records + release manifests → ReleaseSection
  sections/host-captures.ts       pure: dumps, disk, memory, alerts, failed units
  collect-operator-digest.ts      runs each section; a failure becomes 'unavailable'
  render-operator-digest.ts       pure: OperatorDigest → { subject, body }
  fixtures/                       §8.3
tools/deploy/digest.container.test.ts                  just-us-digest in a Linux container
tools/deploy/operator-mail.test.ts                     just-us-operator-mail with a stub aws
tools/deploy/set-digest-recipient.test.ts
tools/deploy/digest-vocabulary.test.ts                 words copied from packages/web have not drifted
```

Changed:

| File | Change |
|---|---|
| `packages/ingest/src/cli.ts` | register `operator-digest` (its subcommand-list test too) |
| `deploy/jobs/entrypoint.sh` | word `operator-digest` → `cli.ts operator-digest "$@"`; usage line |
| `deploy/bin/just-us-lib.sh` | `record_synthetic_lookups` (§3.5) |
| `deploy/bin/just-us-smoke`, `just-us-rate-limit-probe` | call it after their lookup POSTs |
| `deploy/bin/just-us-deploy` | add `just-us-digest.timer` to `TIMERS` |
| `deploy/inputs.env` | `DIGEST_TO=` and `DIGEST_FROM=`, empty, with a comment |
| `deploy/aws/staging-stack.yaml` | role policy `just-us-operator-mail` (§7.3) |
| `tools/deploy/{stack-template.adversarial,systemd-units,deploy-scripts}.test.ts` | §7.4, §8 |
| `docs/research/ec2-staging-runbook.md` | setup steps, the `digest` failure row, "seven timers" |

The TypeScript sits in `packages/ingest` next to `qa/` because it calls `collectQaReport` and reads `ingest_runs`. A
new workspace package would touch the lockfile, the Dockerfile manifests and the project references for one command.

### Schema changes

None. `page_views_daily` belongs to M2-25.

## 3. Public interfaces

### 3.1 The model

```ts
// digest-text.ts
declare const digestTextBrand: unique symbol;
/** Text that passed a sanitiser in this file. The renderer accepts no other free text. */
export type DigestText = string & { readonly [digestTextBrand]: true };

/** Free text written by our own code (QA `observed`, alert summaries). Redacts, flattens to one line, truncates. */
export function toDigestText(raw: string, maximumLength: number): DigestText;
/** A visitor-supplied referrer host, or null when it is not a plain public hostname (§3.4). */
export function toReferrerHost(raw: string): DigestText | null;
/** A path of a page in the current release, or null (§3.4). */
export function toPublishedPath(raw: string, publishedPaths: ReadonlySet<string>): DigestText | null;

// digest-model.ts
export const SECTION_UNAVAILABLE_REASONS = [
  'capture-missing',   // the host command failed, so its file is absent
  'capture-malformed', // the file exists but does not parse
  'database-error',
] as const;
export type SectionUnavailableReason = (typeof SECTION_UNAVAILABLE_REASONS)[number];
/** A section, or why there is none. `Result` is @just-us/shared's. */
export type DigestSection<T> = Result<T, SectionUnavailableReason>;

export interface DigestWindow {
  /** Monday 00:00 Indianapolis, inclusive. */
  readonly startAt: string;
  /** The next Monday 00:00 Indianapolis, exclusive. */
  readonly endAt: string;
  /** Alerts are read from here (the last sent digest) to collectedAt. */
  readonly alertsSinceAt: string;
  readonly collectedAt: string;
}

export interface LookupSection {
  readonly attempted: number;
  readonly byGroup: Readonly<Record<LookupAttemptGroup, number>>;
  /** Non-zero outcomes inside each attempt group, largest first. */
  readonly outcomes: readonly { readonly outcome: LookupOutcomeWord; readonly count: number }[];
  /** Requests that were not a submitted address form. */
  readonly notAttempts: number;
  /** Outcome words this build does not know: a deploy changed the vocabulary. */
  readonly unrecognised: number;
  /** Our own smoke and probe requests, already subtracted. */
  readonly synthetic: number;
}

export type PageViewSection =
  | { readonly kind: 'no-data' }                                   // table absent or empty
  | { readonly kind: 'nothing-this-week'; readonly lastDay: string }
  | {
      readonly kind: 'views';
      readonly daysWithData: number;                               // of 7
      readonly successfulViews: number;
      readonly byStatusClass: readonly { readonly statusClass: string; readonly count: number }[];
      readonly topPages: readonly CountedText[];                   // at most 10
      readonly otherPageViews: number;
      readonly topReferrers: readonly CountedText[];               // at most 10
      readonly otherReferrerViews: number;                         // rejected or below the cut
      readonly noReferrerViews: number;
    };
export interface CountedText { readonly text: DigestText; readonly count: number }

export interface IngestScopeSummary {
  readonly scope: DigestText;
  readonly succeeded: number;
  readonly failed: number;
  readonly running: number;
  readonly inserted: number;
  readonly updated: number;
  readonly failedItems: number;
  readonly lastSucceededAt: string | null;
}

export interface QaSection {
  readonly checks: readonly {
    readonly id: QaCheckId;
    readonly status: QaCheckStatus;
    /** Only for warn and fail. */
    readonly detail: DigestText | null;
  }[];
}

export interface ReleaseSection {
  readonly built: number;
  readonly failed: number;
  readonly current: { readonly name: string; readonly builtAt: string; readonly htmlPageCount: number } | null;
  readonly held: boolean;
}

export interface DumpSection {
  readonly inWindow: number;
  readonly newest: { readonly at: string; readonly bytes: number } | null;
  readonly oldestInWindowBytes: number | null;
}

export interface HostSection {
  readonly disk: { readonly totalBytes: number; readonly availableBytes: number };
  readonly memory: { readonly totalBytes: number; readonly availableBytes: number };
  readonly swap: { readonly totalBytes: number; readonly usedBytes: number };
}

export interface AlertSection {
  /** Grouped by unit, newest first. */
  readonly alerts: readonly {
    readonly subject: DigestText;
    readonly summary: DigestText;
    readonly count: number;
    readonly lastAt: string;
  }[];
  readonly failedUnitsNow: readonly DigestText[];
}

export interface OperatorDigest {
  readonly window: DigestWindow;
  readonly lookups: DigestSection<LookupSection>;
  readonly pageViews: DigestSection<PageViewSection>;
  readonly ingest: DigestSection<readonly IngestScopeSummary[]>;
  readonly qa: DigestSection<QaSection>;
  readonly releases: DigestSection<ReleaseSection>;
  readonly dumps: DigestSection<DumpSection>;
  readonly host: DigestSection<HostSection>;
  readonly alerts: DigestSection<AlertSection>;
}

// render-operator-digest.ts. Pure.
export interface RenderedDigest { readonly subject: string; readonly body: string }
export function renderOperatorDigest(digest: OperatorDigest): RenderedDigest;
export function unavailableSections(digest: OperatorDigest): readonly (keyof OperatorDigest)[];

// collect-operator-digest.ts
export interface OperatorDigestDependencies {
  readonly db: Database;
  readonly clock: Pick<Clock, 'now'>;
  readonly logger: Logger;
  readonly captures: DigestCaptureReader;
  readonly site: PublishedSiteReader;
}
/** Reads /app/digest/in. `null` = the capture is absent. */
export interface DigestCaptureReader {
  readonly lines: (name: DigestCaptureName) => Promise<AsyncIterable<string> | null>;
  readonly text: (name: DigestCaptureName) => Promise<string | null>;
}
/** Reads the site directory the jobs service already mounts at /app/site. */
export interface PublishedSiteReader {
  readonly releaseManifests: () => Promise<readonly unknown[]>;
  readonly currentReleaseName: () => Promise<string | null>;
  readonly isHeld: () => Promise<boolean>;
  /** The candidates that are pages (client/<path>/index.html) of the current release. */
  readonly publishedPathsAmong: (candidates: readonly string[]) => Promise<ReadonlySet<string>>;
}
export function collectOperatorDigest(deps: OperatorDigestDependencies): Promise<OperatorDigest>;
```

### 3.2 Boundaries

Every capture, database row and manifest is parsed with zod. The captures, all in the `in/` directory:

```ts
export const DIGEST_CAPTURES = {
  window: 'window.json',            // { startAt, endAt, alertsSinceAt, collectedAt } as epoch seconds
  lookups: 'lookups.ndjson',        // journalctl -o json, SYSLOG_IDENTIFIER=just-us-web
  synthetic: 'synthetic.ndjson',    // SYSLOG_IDENTIFIER=just-us-synthetic
  releases: 'releases.ndjson',      // --unit just-us-site-release.service
  alerts: 'alerts.ndjson',          // SYSLOG_IDENTIFIER=just-us-alert, since the last digest
  failedUnits: 'failed-units.txt',
  dumps: 'dumps.json',
  disk: 'disk.txt',
  memory: 'memory.txt',
} as const;
export type DigestCaptureName = (typeof DIGEST_CAPTURES)[keyof typeof DIGEST_CAPTURES];

/** The journal envelope. MESSAGE is an array of bytes when it is not valid text; such lines are skipped. */
const journalEntrySchema = z.object({
  __REALTIME_TIMESTAMP: z.string().regex(/^\d+$/),            // microseconds
  MESSAGE: z.union([z.string(), z.array(z.number()), z.null()]),
});
const lookupLineSchema = z.object({
  msg: z.literal('address lookup request finished'),
  outcome: z.string(),
});
const syntheticLineSchema = z.object({
  msg: z.literal('synthetic lookups finished'),
  statuses: z.string().regex(/^\d{3}(?: \d{3})*$/),
});
const pageViewRowSchema = z.object({
  day: z.iso.date(),
  path: z.string(),
  status_class: z.string(),
  referrer_host: z.string().nullable(),
  count: z.coerce.number().int().nonnegative(),
});
```

A journal line whose message is not JSON, or has another `msg`, is not ours and is ignored: the same identifiers carry
other lines. A capture whose **envelope** does not parse is `capture-malformed`.

Only `outcome` is read from a lookup line. `err`, district codes and timings are never picked up.

### 3.3 Lookup outcome groups

"Attempted" means somebody submitted the address form.

```ts
export const LOOKUP_ATTEMPT_GROUPS = ['matched', 'noMatch', 'failed', 'turnedAway'] as const;
export type LookupAttemptGroup = (typeof LOOKUP_ATTEMPT_GROUPS)[number];
export type LookupOutcomeGroup = LookupAttemptGroup | 'notAnAttempt';

export const LOOKUP_OUTCOME_GROUPS = {
  resolved: 'matched',
  'no-match': 'noMatch',
  ambiguous: 'noMatch',
  'outside-indiana': 'noMatch',
  'invalid-address': 'noMatch',
  'layer-missing': 'failed',
  'placeholder-district': 'failed',
  'census-unavailable': 'failed',
  'census-contract-violation': 'failed',
  'district-reference': 'failed',
  failed: 'failed',
  'rate-limited': 'turnedAway',
  busy: 'turnedAway',
  'client-gone': 'turnedAway',
  'malformed-form': 'notAnAttempt',
  'body-too-large': 'notAnAttempt',
  'unsupported-content-type': 'notAnAttempt',
  'method-redirect': 'notAnAttempt',
  'method-not-allowed': 'notAnAttempt',
  'query-rejected': 'notAnAttempt',
} as const satisfies Readonly<Record<string, LookupOutcomeGroup>>;
export type LookupOutcomeWord = keyof typeof LOOKUP_OUTCOME_GROUPS;
```

- **matched**: the visitor saw legislators.
- **noMatch**: the service worked and the address did not lead to Indiana legislators.
- **failed**: our side or the Census Bureau's side did not work. This is the number to act on.
- **turnedAway**: the request ended before an answer (rate limit, overload, visitor left).
- **notAnAttempt**: GETs to the results URL, malformed bodies. Mostly crawlers; shown as one number.

`packages/ingest` must not depend on `packages/web`, so the words are repeated here.
`tools/deploy/digest-vocabulary.test.ts` reads both source files and fails when `LOOKUP_OUTCOME_KINDS` and these keys
differ, or when the two matched `msg` strings change. At run time an unknown word is counted as `unrecognised` and
printed, never dropped.

### 3.4 Redaction rules

The logger's redaction hook is not enough. R§6 shows it misses IPs, keys, e-mail addresses and ZIPs. I also ran
`scrubStreetAddresses` on lower-case and hyphenated spellings (`1 nonexistent fixture way`): they pass through
unchanged. The digest therefore has its own rules, by source of the text.

| Text | Who controls it | Rule |
|---|---|---|
| Page path | visitor | Printed only if it is a page of the current release (`client/<path>/index.html` exists), or the constants `/` and `/lookup/results`. Checked for `^/[A-Za-z0-9/_.-]*$`, no `..`, at most 120 characters before touching the disk. Everything else is only counted. Not-found paths are never printed. |
| Referrer host | visitor | `toReferrerHost`: lower-cased; at most 60 characters; dot-separated labels of `[a-z0-9-]`; last label alphabetic (so no IP). Rejected when any label is over 30 characters, has five digits in a row (a ZIP), has 16 or more characters mixing letters and digits (a key), or matches `^\d+-` (a street address). A scheme, port, path, query or `@` fails the charset. Rejected hosts are only counted. |
| QA `observed` / `expectation`, alert `subject` / `summary`, scope, unit name | our code | `toDigestText`, below |
| Ingest `error` text | our code quoting sources | Not printed at all. The digest gives scope and counts and names the log command. |
| Release name, check id, instants, numbers | our code | Parsed by their own pattern or type, then formatted |

`toDigestText`, in order: cut to 500 characters (bounds the regex work); percent-decode (malformed sequences stay) and
`+` → space; control, bidi and line-break characters → space; then replace each match with `[removed]`:

1. e-mail addresses;
2. IPv4 and IPv6 candidates confirmed by `node:net` `isIP` (so `03:15:11` is kept);
3. `key|token|secret|password|authorization` followed by `:` or `=` and a value; and any run of 24 or more
   `[A-Za-z0-9_-]` holding both letters and digits;
4. `scrubStreetAddresses`, then a case-insensitive pattern the shared hook lacks: a number, one to four words and a
   street suffix, joined by spaces, `-` or `_`;
5. a stand-alone five-digit number, with or without `+4` (not one inside a path, slug or comma-grouped number).

Finally collapse spaces and truncate with `...`. Losing an occasional legitimate word is acceptable; leaking is not.

`DigestText` is a branded type, so passing an unsanitised string to the renderer is a compile error.

**Residual, stated plainly:** a visitor can forge a Referer such as `some-words.example.com`, and the hostname will be
printed. The digest labels the list "sent by browsers, can be faked".

### 3.5 Our own smoke and probe lookups

**Correction to the brief:** the smoke and the probe send no marker header today, so there is none to reuse.

A new header plus a `probe: true` log field is not the least invasive choice. `LOOKUP_LOG_KEYS` is typed into
`LOOKUP_LOG_DISCLOSURE`, so a new key does not compile until the public methodology page describes it. It would also
change the lookup handler's rule that no request header is logged, and any visitor could send the header.

Chosen: **count them separately**, with no change to `packages/web`. The scripts already know what they sent, so they
say so in the journal:

```bash
# record_synthetic_lookups <status>...: one line under just-us-synthetic, so just-us-digest can subtract our own
# lookups. Does nothing where systemd-cat is missing (a laptop).
record_synthetic_lookups() {
  command -v systemd-cat >/dev/null 2>&1 || return 0
  printf '{"msg":"synthetic lookups finished","statuses":"%s"}\n' "$*" | systemd-cat -t just-us-synthetic
}
```

The invented address can only end as `no-match` (200) or `rate-limited` (429), so the digest subtracts 200s from
`no-match` and 429s from `rate-limited`, never below zero. Other statuses are not subtracted, because the outcome is
ambiguous and a failure during our own check is worth seeing.

**Limit:** a probe run from a laptop (runbook S7, source A) leaves no marker on the box and counts as visitors, as do
manual walkthroughs (M2-27). The digest's lookup section says this in one line.

### 3.6 The sender

The one-method sender is a script contract, because only host root can reach the instance role (R§1.1):

```
just-us-operator-mail <subject-file> <body-file>
  exit 0   accepted by the provider; prints the provider's message id on stderr
  exit 1   not accepted, or not configured; prints an error code, never the address
  exit 2   usage
```

`just-us-digest` calls it as `"$JUST_US_BIN_DIR/just-us-operator-mail"`. The fake is an executable of the same name in
the test's `JUST_US_BIN_DIR`, the mechanism the host-script tests already use. A TypeScript `Sender` interface would
have a fake and no possible real implementation in the container.

Core of the SES implementation:

```bash
request="$scratch/request.json"   # scratch: mktemp -d, 0700, removed on EXIT
jq -n --rawfile subject "$1" --rawfile body "$2" '{
  FromEmailAddress: env.DIGEST_FROM,
  Destination: {ToAddresses: [env.DIGEST_TO]},
  Content: {Simple: {
    Subject: {Data: ($subject | rtrimstr("\n")), Charset: "UTF-8"},
    Body: {Text: {Data: $body, Charset: "UTF-8"}}}}}' >"$request"
if ! message_id="$(aws sesv2 send-email --region "$AWS_REGION" --cli-input-json "file://$request" \
  --query MessageId --output text 2>"$scratch/error")"; then
  code="$(sed -n 's/^.*(\([A-Za-z]*\)) when calling.*$/\1/p' "$scratch/error")"
  die "SES refused the message: ${code:-unknown error}"
fi
```

Two details matter. The addresses travel in a file, not in arguments, so they do not show in `ps`. And AWS error text
can quote the recipient (`MessageRejected` names the unverified address; `AccessDenied` names an identity ARN), so
**stderr is captured and only the error code is logged**.

### 3.7 Command and container

```
ingest operator-digest --input <dir> --output <dir>
```

Writes `subject.txt` and `digest.txt` (temporary file, then rename). Exit 0 complete, 4 written with at least one
unavailable section, 1 unexpected error with nothing written, 2 usage or configuration.

### 3.8 What arrives

Numbers are invented. ASCII only, at most 80 columns, LF line ends.

```
Subject: just us weekly digest: Dec 21 to Dec 27, 2026 (2 alerts)

JUST US, WEEK OF MON DEC 21 TO SUN DEC 27, 2026
Needs a look: 2 alerts, 1 failed ingest run, QA 1 warn

LOOKUPS
  Attempted      48
  Matched        31
  No match       12   no-match 8, outside-indiana 3, invalid-address 1
  Failed          2   census-unavailable 2
  Turned away     3   rate-limited 2, client-gone 1
  Not counted: 64 requests that were not a submitted form, 2 of our own checks.
  Checks run from a laptop count as visitors.

PAGES
  No page-view data yet.

INGEST RUNS
  scope                          ok  failed  running  inserted  updated
  federal:bills:119             167       1        0        14      402
    last success Mon Dec 28 06:19
  Details: sudo just-us-logs --unit ingest-federal --since -7d

QA (run now)
  warn  indiana-digest-coverage
        84.1% (observed); at least 85.0% (expected)
  pass  latest-runs-succeeded
  ...

RELEASES
  Built 9, failed 0. Current: 20261228T090011Z-6ab14a7, 4,612 pages.

DUMPS
  7 of 7 nights. Newest Sun Dec 27 03:15, 13.6 MB (13.4 MB a week earlier).

BOX (right now)
  Disk     18.2 GB free of 29.0 GB
  Memory   1.9 GB available of 3.7 GB; swap 0.1 GB used of 2.0 GB

ALERTS SINCE THE LAST DIGEST (Mon Dec 21 07:00)
  2x  just-us-ingest-federal.service, last Wed Dec 23 18:18
      failed (timeout 15); see just-us-logs --unit ingest-federal
  Units in a failed state now: none
```

The sections follow the card's order. The alerts section is last and is summarised on the second line, so it is seen.
An unavailable section keeps its heading and prints, for example, `Not available: the database could not be read.`

## 4. Data flow

### 4.1 Main path

1. The timer starts `just-us-digest`. It requires root, loads `host.env` and the image tag, and takes the lock `digest`
   (a held lock is an error: a second digest is never expected).
2. Unless `--dry-run`: fail when `DIGEST_TO` or `DIGEST_FROM` is empty, naming `just-us-set-digest-recipient`.
3. Compute the window with GNU `date` under `TZ=America/Indiana/Indianapolis`: the end is the most recent Monday 00:00
   (today, on a Monday), the start is seven calendar days before. A retry on Tuesday therefore reports the same week.
4. Read `$JUST_US_STATE_DIR/operator-digest-sent` (`<window end> <collected at>`). Same window end and no `--force`:
   log "already sent" and exit 0. Alerts are read from its `collected at`, or from the window start when absent.
5. Create `$JUST_US_RUN_DIR/digest.XXXXXX` (tmpfs, 0700 root, removed on EXIT) with `in/`, and `out/` owned by uid 1000.
6. Capture (§4.2). A failed command removes its partial file, logs its name and continues.
7. `compose --profile jobs run --rm -T --no-deps -v "$scratch/in:/app/digest/in:ro" -v "$scratch/out:/app/digest/out"
   jobs operator-digest --input /app/digest/in --output /app/digest/out`. Accept exit 0 or 4; otherwise fail.
8. Check both outputs: regular file, **not a symlink**, 1 byte to 64 KiB. Root is about to mail a file written by
   uid 1000; a link to `jobs.env` must not be followed.
9. `--dry-run`: print both and stop. No send, no state change.
10. Send with `just-us-operator-mail`. Failure: exit 1, state unchanged.
11. Write the state file (temporary, then rename).
12. If the container exited 4: exit 1 **after** the send, so the missing section also raises the normal alert.

### 4.2 Captures

```bash
since="@$window_start" until="@$window_end"
journal=(journalctl --no-pager -o json --all --output-fields=MESSAGE)
capture lookups.ndjson   "${journal[@]}" --since "$since" --until "$until" SYSLOG_IDENTIFIER=just-us-web
capture synthetic.ndjson "${journal[@]}" --since "$since" --until "$until" SYSLOG_IDENTIFIER=just-us-synthetic
capture releases.ndjson  "${journal[@]}" --since "$since" --until "$until" --unit just-us-site-release.service
capture alerts.ndjson    "${journal[@]}" --since "@$alerts_since" SYSLOG_IDENTIFIER=just-us-alert
capture failed-units.txt systemctl --failed --no-pager --plain --no-legend 'just-us-*'
capture dumps.json       aws s3api list-objects-v2 --region "$AWS_REGION" --bucket "$DUMPS_BUCKET" \
  --prefix dumps/daily/ --query 'Contents[].{key:Key,size:Size,lastModified:LastModified}' --output json
capture disk.txt         df -B1 --output=size,avail /
capture memory.txt       free -b
```

`--all` matters: without it `-o json` turns a field over 4,096 bytes into null, and a lookup line with an `err` stack
can exceed that (R§4.1). Those are exactly the failed lookups.

**Two departures from the brief.** The inputs are a directory of raw captures, not one JSON file: assembling one would
put parsing into bash and jq, where it is hardest to test. And `just-us-status` is not captured: its text is for people,
and every fact in it comes from the sources above; the failed-unit list is taken directly.

### 4.3 Sections from the database

`collectOperatorDigest` runs the sections one after another; each failure is contained in its own section.

- **Ingest:** `ingest_runs` with `started_at` in the window, grouped by scope, plus the last success per scope.
- **QA:** calls `collectQaReport` in process. This is the function behind `ingest qa --json`, so the result is the same
  without a second container or a JSON round trip. Nothing is stored. A failing check is content, not an error: it does
  not change the exit code (the daily `just-us-qa` unit already alerts on it).
- **Page views:** §4.5.

### 4.4 Releases and dumps

Builds are counted from `site release finished` lines with `decision: "build"`, plus kept `release.json` manifests
built in the window, de-duplicated by name. The second source exists because a deploy's forced release runs outside the
systemd unit and is not in that unit's journal. Only five releases are kept, so more than five deploys in a week can
undercount. Failures are `site release failed` lines.

Seven daily dumps are expected. The newest size is compared with the oldest of the window.

### 4.5 Page views before and after M2-25

The reader asks `to_regclass('public.page_views_daily')` first and queries with SQL parsed by zod, so this card builds
and runs whether or not M2-25 has merged.

| State | Printed |
|---|---|
| Table absent, or no rows ever | `No page-view data yet.` |
| Rows exist, none in the window | `No page views recorded this week. Last day with data: ...` (the fold is broken) |
| Fewer than 7 days | the figures, and `5 of 7 days have data` |

None of these is an "unavailable" section, so none raises an alert.

M2-25's research (not yet its design) says the log keeps no user agent, so crawlers cannot be separated from people. The
section says "Includes crawlers and our own checks" under the figures. It also expects the table to be private to the web
role; the jobs container reads as the owner, so that does not matter here.

Assumed of M2-25, for its designer to confirm: `day` is an Indianapolis calendar date; `status_class` is text such as
`2xx`; an absent referrer is null or empty; Sunday is folded before Monday 07:00.

## 5. Error taxonomy

### 5.1 Typed results

| Situation | Modelled as | Effect |
|---|---|---|
| Capture file absent / unparseable | `err('capture-missing')` / `err('capture-malformed')` | heading with "Not available"; container exit 4 |
| Database unreachable, or a section's query fails | `err('database-error')`, logged with `err` on stderr | same, for each affected section |
| No page-view data | `PageViewSection` kinds | normal digest |
| Unknown outcome word | `unrecognised` count | printed |

Sending a partial digest and then failing the unit is deliberate. "The database could not be read" is the most useful
thing a digest can say that week.

### 5.2 Failures

| Failure | Where | Result |
|---|---|---|
| Bad `--input`/`--output`, bad environment | command | exit 2 |
| `window.json` absent or invalid | `DigestWindowError`, code `INGEST_DIGEST_WINDOW` (extends `JustUsError`, added to `INGEST_ERROR_CODES`) | exit 1, nothing written: without a window no figure means anything |
| Recipient or sender not set | `just-us-digest`, before any work | exit 1 |
| Output missing, a symlink, empty or too large | `just-us-digest` | exit 1, nothing sent |
| SES refuses | `just-us-operator-mail` | exit 1, error code only |

### 5.3 Who finds out

Every non-zero exit fires `OnFailure=just-us-unit-failed@%n.service`, as for every unit.

**The gap:** that alert is one journal line. Nothing pushes it. If sending is broken, the message that would say so is
the one that did not arrive. Two things soften it: alerts are read since the last *sent* digest, so the first digest
that gets through lists the failures of the silent weeks; and the runbook gains the rule "no mail by Monday 08:00: run
`sudo just-us-status`". SES accepting a message also does not prove delivery; a bounce or suppression is not visible on
the box.

Only `just-us-alert` lines (unit failures) are listed. Warning-level operational events stay in
`just-us-logs --events`; the lasting ones also show up as QA checks.

## 6. Idempotency, rate limits and retries

- **Re-runs:** keyed by the window end in the state file. A second run for a sent week does nothing, so `Persistent=true`
  catch-up after downtime is safe. `--force` resends.
- **At least once:** a crash between the send and the state write causes one duplicate. Preferred over a lost digest.
- **Retries:** the AWS CLI's own. There is no unit restart (`systemd-units.test.ts` forbids `Restart=`). The operator
  reruns `sudo systemctl start just-us-digest.service`, and the week is unchanged.
- **Limits:** one message a week against a sandbox quota of 200 a day. No source API is called.
- **Load:** one jobs container (1.5 GB cap) at 07:00. It can overlap the 06:30 Indiana ingest, as the hourly federal run
  already does. A run in progress prints as `running`. QA reads one read-only snapshot.
- **Journal:** kept 3 months or 1 GB. If the size cap ever cut into the week, lookups would undercount silently; at
  current volume this is not close.

## 7. Configuration

### 7.1 Settings

| Name | Where | Default | Note |
|---|---|---|---|
| `DIGEST_TO` | `/etc/just-us/host.env` | empty | written by `just-us-set-digest-recipient` |
| `DIGEST_FROM` | `/etc/just-us/host.env` | empty; the script writes `digest@just-us.fyi` | must match the IAM condition |
| `--dry-run` | `just-us-digest` | off | print, do not send |
| `--force` | `just-us-digest` | off | resend a sent week |

`deploy/inputs.env` carries both keys empty. The existing box does not get them from there (`host.env` is seeded once);
the script adds them.

`just-us-set-digest-recipient` takes **no argument**: `sudo` writes its command line to the journal. It reads the
address twice with `read -r -s`, requires a match, and validates it against
`^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$`. That charset is also shell-safe, which matters
because `host.env` is sourced. It then replaces the two lines through a candidate file and `mv`, as
`just-us-set-site-address` does. Its messages never contain the value. Caddy needs no restart.

`host.env` is mode 0644 but its directory is 0750 root, so other users on the box cannot read it.

### 7.2 Units

```ini
# just-us-digest.timer
[Timer]
OnCalendar=Mon *-*-* 07:00:00 America/Indiana/Indianapolis
Persistent=true
```

The service copies `just-us-dump.service` (oneshot, `EnvironmentFile`, `After`/`Requires=docker.service`, `OnFailure`,
`TimeoutStopSec=90`) with `ExecStart=/srv/just-us/bin/just-us-digest` and `TimeoutStartSec=15min`.

### 7.3 IAM

Added under `InstanceRole.Policies`:

```yaml
        # M2-26: the weekly operator digest, sent by root on the host (containers cannot reach IMDS).
        # One action, one sending identity, one From address. Not the resident digest (M4).
        - PolicyName: just-us-operator-mail
          PolicyDocument:
            Version: "2012-10-17"
            Statement:
              - Effect: Allow
                Action: ses:SendEmail
                Resource: !Sub "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/just-us.fyi"
                Condition:
                  StringEquals:
                    ses:FromAddress: digest@just-us.fyi
```

The SES identities are created by hand (§7.5), not in the template: the domain identity is account-level, may outlive
this stack, and the recipient identity would put a personal address in the repository.

**[unverified] Sandbox authorisation.** SES in the sandbox is widely reported to check `ses:SendEmail` against the
*recipient's* identity too, which would make this policy answer `AccessDenied` (R§3). The first real send settles it. If
it happens, in order of preference:

1. **Use a recipient on `just-us.fyi`**, for example `operator@just-us.fyi`, forwarded to the real mailbox by the
   Namecheap forwarding already set up for the domain. The verified domain covers it, so both identities are the one in
   the policy, no second verification is needed, and no personal address sits on the box. [inferred; tested by the same
   send]
2. Add the recipient's identity ARN as a `NoEcho` stack parameter. It stays out of the repository. It needs
   `stack.sh` and the test to know the parameter.
3. The SNS fallback (§9.1).

Widening the resource to `identity/*` is not on the list.

### 7.4 The test that must change

`tools/deploy/stack-template.adversarial.test.ts`, test "every statement is Allow, names no wildcard action and no
wildcard resource", currently requires every action to match `/^s3:[A-Za-z]+$/`. Replace that one assertion with a
closed list:

```ts
/** Everything the instance role may do. Adding a line here is a security decision. */
const ALLOWED_ROLE_ACTIONS: ReadonlySet<string> = new Set([
  's3:PutObject',
  's3:GetObject',
  's3:ListBucket',
  'ses:SendEmail',
]);
// in the loop, instead of toMatch(/^s3:[A-Za-z]+$/):
expect(ALLOWED_ROLE_ACTIONS.has(action), action).toBe(true);
```

and add one test:

```ts
it('may send mail only as digest@just-us.fyi, through the one domain identity', () => {
  const mail = statements().filter((statement) =>
    actionsOf(statement).some((action) => !action.startsWith('s3:')),
  );
  expect(mail).toHaveLength(1);
  expect(mail[0]).toMatchObject({
    Action: 'ses:SendEmail',
    Condition: { StringEquals: { 'ses:FromAddress': 'digest@just-us.fyi' } },
  });
  expect(JSON.stringify(mail[0]?.Resource)).toMatch(/:identity\/just-us\.fyi"/);
});
```

(`PolicyStatement` gains an optional `Condition`.) Also assert that `digest@just-us.fyi` is the only e-mail address in
the template text.

Why it stays safe: the old pattern accepted *any* S3 action, `s3:DeleteObject` included, and relied on another test to
catch it. The list accepts four exact actions, so it is stricter for S3 and admits exactly one thing outside it. The
`Allow`, wildcard-resource, write-only-under-`dumps/` and no-delete assertions are untouched. The most a compromised
root on the box gains is sending mail as `digest@just-us.fyi`; in the sandbox, only to verified recipients.

### 7.5 Rollout

Steps marked **D** need Dakota. Nothing here sends mail until step 7.

1. **D** Laptop: create the domain identity and list its records.

   ```bash
   aws sesv2 create-email-identity --region us-east-2 --email-identity just-us.fyi
   aws sesv2 get-email-identity --region us-east-2 --email-identity just-us.fyi --query DkimAttributes.Tokens
   ```

2. **D** Namecheap, Advanced DNS: add **three CNAME records**. Host `<token>._domainkey` (without the domain), value as
   shown under "Publish DNS records" on the identity's page in the SES console, normally `<token>.dkim.amazonses.com`.
   Leave the existing MX and SPF records alone. Wait until `--query DkimAttributes.Status` says `SUCCESS`.
3. **D** Verify the recipient: SES console (us-east-2), Create identity, E-mail address. **Click the link** in the
   message from AWS within 24 hours. Using the console keeps the address out of shell history. (Not needed with a
   `just-us.fyi` recipient, Q1.)
4. Laptop: `deploy/laptop/stack.sh`. The change set must show only `InstanceRole`, Modify, no replacement.
5. Laptop `just deploy-publish <ref>`; box `sudo just-us-deploy <sha>`. This enables the timer. Before the next Monday:
   **D** `sudo just-us-set-digest-recipient`.
6. Failure drill, before the first real send. On the box, change `DIGEST_FROM` in `host.env` to
   `drill@just-us.fyi` (the IAM condition refuses it), run `sudo systemctl start just-us-digest.service`, and expect it
   to fail with an error code and no address. `sudo just-us-logs --events --since -10min` must show the alert. Set
   `DIGEST_FROM=digest@just-us.fyi` again.
7. Box: `sudo just-us-digest --dry-run`, read it (the drill's alert is listed); then
   `sudo systemctl start just-us-digest.service`.
   - `AccessDeniedException`: §7.3, option 1.
   - `MessageRejected`: an identity is not verified, or is in another region.
8. **D** Confirm that it arrived and was not in spam, and that "show original" says DKIM passes with domain
   `just-us.fyi`.
9. The following Monday: the timer's own digest arrives and covers the next week.

Rollback: `sudo systemctl disable --now just-us-digest.timer` (the next deploy enables it again). The role statement can
stay or be removed by a stack update.

**Methodology page.** The digest stores and discloses nothing new about a visitor: it mails counts to the operator. The
page should still say so. M2-25 is already rewriting that paragraph; proposed sentence for it: "Once a week the server
e-mails these counts to the person who runs the site." If M2-25 merges first without it, this card adds it.

## 8. Test plan

### 8.1 Acceptance criteria

| Criterion | Test | Kind |
|---|---|---|
| Timer sends one digest a week | `systemd-units.test.ts`: the timer joins the approved list; Monday 07:00 Indianapolis; the shared oneshot/`OnFailure`/docker assertions apply automatically | unit |
| | `digest.container.test.ts`: a run calls the sender once; a second run does not; `--force` does; `--dry-run` neither sends nor writes state | container |
| | the window is Monday 00:00 to Monday 00:00 local, seven calendar days, whatever weekday the test runs | container |
| With the sections above | `render-operator-digest.test.ts`: full golden text; headings in the card's order; every line at most 80 columns and ASCII, also with the longest allowed values | unit |
| | each `sections/*.test.ts`: fixtures → section | unit |
| | `collect-operator-digest.integration.test.ts`: seeded `ingest_runs`, real QA, page views absent / empty / stale / partial / full | integration |
| Failed send fires the alert | sender exits 1 → digest exits 1, state unchanged; container exit 4 → sent, then exit 1 | container |
| | `OnFailure` pinned for every timed service | unit |
| | failure of a previous week appears in the next digest: alerts start at the last *sent* instant | container + unit |
| Never an address, IP or key | §8.2 | unit |
| Sender has a fake | the stub sender in `digest.container.test.ts`; the real one against a stub `aws` in `operator-mail.test.ts` | container, unit |
| Real sender chosen, tradeoffs recorded | §9 and gate 1 | review |

### 8.2 The redaction test

`digest-redaction.test.ts` builds one input per free-text field: page path, referrer host, QA `observed` and
`expectation`, alert `subject` and `summary`, ingest scope, ingest `error`, unit name, unknown lookup `outcome`. Into
each it plants every one of these, then collects, renders, and asserts that none appears in the subject or body:

- IPv4 and IPv6 from the documentation ranges (`203.0.113.7`, `2001:db8::7`), plain and with a port;
- `api_key=` with a 40-character fake value, `X-API-KEY: ...`, and the bare value;
- `46999`, `46999-1234`;
- `someone@example.com`;
- `1 Nonexistent Fixture Way, Nowhere, IN 46999`: as is, lower-case, percent-encoded, `+`-joined, hyphenated.

The comparison lower-cases both sides and strips separators, so a half-redacted address fails. Controls prove that the
test would notice: a published path, `news.example.com`, `03:15:11` and `/bills/us/119/hr/10545` must survive.

`digest-text.test.ts` covers each rule alone, control and bidi characters, line breaks (no forged section heading), and
a long adversarial string within a work bound.

### 8.3 Other tests

| Test | Checks |
|---|---|
| `operator-mail.test.ts` | exact request JSON (quotes, newlines, backslashes in the body survive); neither address in `aws`'s arguments; stub errors that quote the address produce only the code; missing configuration exits 1 |
| `digest.container.test.ts` | a failing `aws`, `df` or `journalctl` capture still leads to a digest; a symlinked, empty or oversized output is refused; scratch is removed on success and failure |
| `set-digest-recipient.test.ts` | valid, mismatched and hostile input (`$(...)`, spaces, quotes, newline); other `host.env` lines unchanged; address on neither stdout nor stderr |
| `lookups.test.ts` | all 20 outcomes; synthetic subtraction and its floor; unknown word; oversized `err` line; foreign and non-JSON lines |
| `digest-vocabulary.test.ts` | §3.3 |
| `deploy-scripts.test.ts` | the new entrypoint word; the existing per-script rules cover the new scripts |
| `stack-template.adversarial.test.ts` | §7.4 |

`operator-mail.test.ts` runs on the test machine with a real `jq`, because the container image has none and a stubbed
`jq` would test the stub. It skips visibly when `jq` is missing. `just deploy-check` runs shellcheck on every script.

**Fixtures** (`operator-digest/fixtures/`): `journalctl -o json` for lookups, releases and alerts; the S3 listing; `df`;
`free`; a release manifest. The orchestrator records them on the box with the commands of §4.2 (short windows, bucket
name trimmed). R§8 notes that the journal envelope has not been seen yet, so this comes **before** the parsers are
written. The planted values of §8.2 are test inputs added in code, not recorded data.

## 9. Alternatives considered

| Alternative | Why not |
|---|---|
| SNS e-mail | The documented fallback, §9.1. No identity or DNS work, but a fixed AWS sender and footer, an unsubscribe link, and the address held by AWS instead of `host.env`. |
| SES from the operator's own mailbox address | Cannot pass DMARC for a free-mail domain; likely spam or rejection (R§2.1). |
| Postmark or Resend now | Would pre-empt M4. |
| S3 object with a link | Nothing arrives; links signed by the role die within hours. |
| Everything in bash on the host | Counting, redaction and layout in bash and jq; no types; weak tests. |
| Send from the container | Needs the IMDS guard opened, or stored AWS keys. |
| Marker header and `probe` log field | §3.5. |
| Store a QA or digest history | No criterion needs it. |
| Refuse to send when a final scan finds something suspicious | The input is visitor-influenced, so a false positive could silence the digest. Redacting per field cannot. |

### 9.1 SNS fallback

Not built. Switching means:

1. In `just-us-operator-mail`, replace the `jq` and `aws sesv2` lines with `aws sns publish --topic-arn
   "$DIGEST_SNS_TOPIC_ARN" --subject "$(cat "$1")" --message "file://$2"`. The subject is already ASCII, one line and
   under 100 characters. No other script changes.
2. In the template, a topic and `sns:Publish` on its ARN in place of the SES statement; §7.4's list and test follow.
3. Subscribe the operator's address by hand and click Confirm.

## 10. Open questions for Dakota

1. Which address should receive the digest: your normal mailbox (one verification click, and possibly a blocked first
   send, §7.3), or an alias such as `operator@just-us.fyi` that Namecheap forwards to you? Recommended: the alias. It
   needs no second verification and keeps your personal address off the box.
2. Do you accept that a failed digest is only recorded on the box until the next one gets through (§5.3)? If not, a
   follow-up card can e-mail unit failures at once through the same `just-us-operator-mail`.
3. Is Monday to Sunday, sent Monday at 07:00 Indianapolis time, the week you want?

## Amendment at gate 1 (orchestrator, 2026-12-28, from M2-25 §10)

M2-25's design settled the page-view table differently from the assumptions in §3.2 and §4.5. The implementer follows
this amendment where the two disagree:

- `page_views_daily.day` is a **UTC** day. The digest's week is the seven UTC days Monday to Sunday; the digest states
  "days are UTC" once in the page-view section.
- Columns are `page_type`, `page_path`, `status_class`, `referrer_host`, `view_count`; lookup results carry a type and an
  empty path; an absent referrer is `''`. Reuse `toStoredReferrerHost` from `packages/ingest` (M2-25) instead of a
  second referrer filter.
- `ingest_runs` rows with `source = 'access_log'` are left out of the per-scope ingest table in the digest and listed in
  one line ("page-view folds: N succeeded, M failed").
- Sunday is folded at 00:20 UTC Monday, before the 07:00 Indianapolis send; if the Sunday ledger row is missing the
  section says "Sunday not yet folded".

## Amendment at gate 1, second (Dakota, 2026-12-28): pull from S3, no e-mail

Dakota decided (2026-12-28, "go on the s3 digest") that the digest is **pulled, not e-mailed**. This replaces the SES
sender, the SNS fallback, the IAM change, the DKIM steps, the recipient scripts and `DIGEST_TO`/`DIGEST_FROM`. The
implementer follows this amendment where it disagrees with the sections above; the M4 resident-digest provider decision
stays untouched.

- **Send step → S3 put.** `just-us-digest` (host, root) still captures inputs and has the jobs container render
  `digest.txt`; the send step becomes `aws s3 cp digest.txt s3://$DUMPS_BUCKET/digests/<ISO week, e.g. 2026-W52>.txt`
  with the instance role already allowed on the bucket (verify the existing IAM statement covers the `digests/` prefix;
  if the policy is prefix-scoped to dumps, extend the resource to `digests/*` in the stack template with a test, not a
  new action). The `just-us-operator-mail` script and its tests are not built. A sent week is a week whose object
  exists; `--force` overwrites.
- **Retention.** A bucket lifecycle rule keeps `digests/` for 400 days (the dumps rule must not expire them sooner):
  add it to the CloudFormation template with a test.
- **Laptop recipe.** `just digest [week]` in the root `justfile`: lists `digests/` (newest first) when given no week,
  prints the chosen or latest digest to stdout (`aws s3 cp ... -`), needs `AWS_DEFAULT_REGION=us-east-2` and the
  bucket name from `deploy/inputs.env` or a `DUMPS_BUCKET` env; no credentials or addresses stored. A unit test over
  the recipe body (pattern of `tools/justfile-recipes*`) checks the command shape.
- **Failure visibility.** A failed render or put fails the unit → `OnFailure=just-us-unit-failed@%n.service` (journal
  only, as before). The digest's own "alerts since last digest" section stays. The runbook §6 gains "Monday: run
  `just digest`" and what a missing week means (check `systemctl status just-us-digest.service` over SSM).
- **Privacy unchanged.** The digest text holds no address, IP or key (redaction test as designed); the object is private
  to the bucket (no public ACL, bucket already blocks public access: assert in the stack test).
- **Timer** stays Monday 07:00 America/Indiana/Indianapolis; "days are UTC" note from the first amendment stands.

## Amendments at review (2026-12-28)

- Command and entrypoint word are `digest` (`ingest digest`, `just-us-digest`, `just digest`), not `operator-digest`.
- The whole digest covers a UTC Monday–Sunday ISO week; clock times in the text are Indianapolis.
- The instance role writes and lists `digests/*` but cannot read it; actions pinned to a closed list of three. The laptop reads.
- The S3 object marks a week done; the state file holds only the alert cursor. On any exit 4 the previous cursor is kept
  (alerts may repeat, none are lost); a cursor later than now is treated as one week back with a warning line.
- `just-us-job --mount` exists, restricted to `$JUST_US_RUN_DIR/<path>` → `/app/digest/<name>`; `..` and `/` refused.
- §3.4 superseded: bare five-digit numbers print (counts need them); ZIP shapes are removed only with address context
  (ZIP+4, after `IN`/`Indiana`, after zip/postal/address/near, after a removed street or `word,`). Redaction runs on
  NFKD-folded text with Cyrillic/Greek confusables mapped to Latin; AWS key ids, long secret runs, coordinate pairs,
  `Token`/`Bearer` values and `://…@` credentials are removed. Unit names come from a closed allowlist.
- Referrer hosts come from `page_views_daily` by SQL only; hosts with an all-digit label among three or more labels
  print as "other". QA detail prints `run <uuid> <source> <status>` (five at most), never the message.
- New reason `site-unreadable`.
