# M2-26 research: weekly operator digest

Date: 2026-12-28. No card, code or AWS resource was changed. AWS calls were read-only, from the laptop's IAM user
(`aws sts get-caller-identity` succeeded), `AWS_DEFAULT_REGION=us-east-2`. No request was made to the staging box.

Tags: **[live]** run today; **[repo]** read in this checkout; **[run]** repo code executed locally; **[docs]** vendor
page fetched today; **[memory]** not verified; **[inferred]** follows from tagged facts, not itself observed.

## 1. Summary

1. Only **root host processes** can use the instance role. `just-us-imds-guard.service` rejects IMDS for every other uid,
   so the jobs container (uid 1000) cannot call SES or SNS with the role, and it has no journal mount. [repo]
2. The host has **no Node**: `install.sh` installs Docker, Caddy, jq, git, the AWS CLI (snap) and `just`. [repo]
3. The role allows S3 only, plus the SSM managed policy. No SES, SNS or CloudWatch. [live]
4. SES in us-east-2 is in the **sandbox** (200/24 h, 1/s), sending enabled, **zero identities**. [live]
5. A free-mail From address verified as an e-mail identity cannot DMARC-align through SES; `just-us.fyi` can, with
   three DKIM CNAMEs. [docs] + [inferred]
6. **Nothing pushes alerts.** `just-us-alert` is only a journal line. A failed send would fire `OnFailure` and nobody
   would be told unless they ran `just-us-status` or `just-us-logs --events`. [repo]
7. The QA report is not stored; releases are pruned to 5; `just-us-status` prints text, not JSON. [repo]
8. The redaction hook does **not** strip IPs, API keys, e-mail addresses, bare ZIPs or hyphenated address slugs. [run]
9. `host.env` is seeded once; new keys in `inputs.env` or `host.env.example` never reach the existing box. [repo]
10. Adding a non-S3 statement to the role **fails an existing test** (`stack-template.adversarial.test.ts`). [repo]
11. `page_views_daily` (M2-25) does not exist yet; its `path` and referrer host are visitor-controlled strings. [repo] + [inferred]

## 2. Sending one e-mail a week

### 2.1 Amazon SES v2

- IAM: `ses:SendEmail` (access level Write). Resource types: `identity` (required), `configuration-set`, `template`.
  Condition keys include `ses:FromAddress`, `ses:Recipients`, `ses:FromDisplayName`. [docs:
  https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazonsimpleemailservicev2.html]
  A `Raw` (MIME) message may also need `ses:SendRawEmail`; `Simple` text does not. [memory]
- Sandbox, per account per Region: "You can only send mail **to** verified email addresses and domains, or to the
  Amazon SES mailbox simulator", 200 messages/24 h, 1/s. All From identities must be verified, in or out of the
  sandbox. So sandbox is enough when sender and recipient are both verified. [docs:
  https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html]
- State: us-east-2 `ProductionAccessEnabled: false`, `SendingEnabled: true`, `EnforcementStatus: HEALTHY`,
  `Max24HourSend: 200.0`, `EmailIdentities: []`. us-east-1 is also sandbox. Suppression reasons `BOUNCE`,
  `COMPLAINT`. [live: `aws sesv2 get-account`, `list-email-identities`] The account is shared with another stack
  (`finalProjAPI`), so account-level SES settings are shared. [live] + [inferred]
- Single-address verification: `aws sesv2 create-email-identity --email-identity <address>` (or console "Create
  identity"); mail arrives from `no-reply-aws@amazon.com` or `no-reply-aws@verification.amazonses.com` within about
  five minutes; the link expires after 24 hours. [docs: https://docs.aws.amazon.com/ses/latest/dg/creating-identities.html]
- Region: API endpoint `email.us-east-2.amazonaws.com`. [docs: https://docs.aws.amazon.com/general/latest/gr/ses.html]
- Cost: $0.10 per 1,000 e-mails, so a weekly mail is under $0.01 a year. [docs: https://aws.amazon.com/ses/pricing/]
- Call shape (host, AWS CLI): `aws sesv2 send-email --from-email-address <from> --destination ToAddresses=<to>
  --content file://content.json`; output field `MessageId`. SES "can accept a message without sending it".
  [docs: https://docs.aws.amazon.com/cli/latest/reference/sesv2/send-email.html]

```json
{"Simple": {"Subject": {"Data": "string", "Charset": "UTF-8"},
            "Body": {"Text": {"Data": "string", "Charset": "UTF-8"}}}}
```

Sender choices:

| From | Needs | DMARC | Note |
|---|---|---|---|
| The operator's own mailbox as an e-mail identity | one click in one mail | DKIM and MAIL FROM are `amazonses.com` domains, so neither aligns with a free-mail From | recipient = sender, one identity covers both |
| `<something>@just-us.fyi` with `just-us.fyi` as a domain identity | 3 Easy DKIM CNAMEs at Namecheap | aligns through DKIM | the recipient still needs its own verified identity while in the sandbox |

- DMARC passes only if SPF or DKIM aligns with the From domain. [docs:
  https://docs.aws.amazon.com/ses/latest/dg/send-email-authentication-dmarc.html]
- Published today: gmail.com `p=none; sp=quarantine`; yahoo.com `p=reject`; `_dmarc.just-us.fyi` has no record.
  [live: `dig +short TXT`] Expected: a Yahoo From is rejected, a Gmail From may land in spam. Not tested. [inferred]
- `just-us.fyi` uses Namecheap DNS and already has Namecheap e-mail-forwarding MX records and SPF
  `v=spf1 include:spf.efwd.registrar-servers.com ~all`. [live] DKIM CNAMEs are separate names from those. [inferred]

Pros: subject, sender and body are ours; cheap; uses the role already on the box; same service M4 might use or not
(nothing here commits M4). Cons: identity setup; recipient verification while sandboxed; policy change.

### 2.2 SNS e-mail subscription

- IAM `sns:Publish` on one topic ARN [memory]. No topics exist today. [live: `aws sns list-topics`]
- "Customization of the email message body is not supported. The email delivery feature is intended to provide
  internal system alerts." The address must click Confirm; unconfirmed subscriptions are deleted after 48 hours;
  each mail carries an unsubscribe link; a bounce suppresses the address for 7 days. [docs:
  https://docs.aws.amazon.com/sns/latest/dg/sns-email-notifications.html]
- `Subject`: UTF-8, no line breaks, under 100 characters. `Message`: 256 KiB. [docs:
  https://docs.aws.amazon.com/sns/latest/api/API_Publish.html]
- No HTML; sender shows as "AWS Notifications" (`no-reply@sns.amazonaws.com`). [memory]
- Price: first 1,000 e-mail notifications a month free, then $2.00 per 100,000. [live: AWS price list
  `.../offers/v1.0/aws/AmazonSNS/current/us-east-2/index.json`]

Pros: no identity or DMARC work, no sandbox; the address lives only in the subscription (topic ARN in config).
Cons: fixed sender and footer; unsubscribe link; plain text only. An address held by SNS rather than `host.env`
differs from the card's wording about the recipient.

### 2.3 No e-mail: object in S3 (with or without a presigned link)

- The role can already `PutObject` under `dumps/*`, so a digest object there needs no policy change. Lifecycle rules
  cover `dumps/daily|predeploy|monthly/` only, so another `dumps/` prefix would not expire. [live] + [repo]
- A presigned URL signed with EC2 instance-role credentials lasts only as long as they do (typically 6 hours). [docs:
  https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html]
- Pros: nothing to verify. Cons: nothing arrives; a weekly link would usually be dead when read; does not meet
  "a weekly e-mail".

## 3. IAM today, and the change

Attached: `AmazonSSMManagedInstanceCore` (v2 document: `ssm:*` read/inventory subset, `ssmmessages:*Channel`,
`ec2messages:*`, all on `*`; no `ses`, `sns`, `logs`, `cloudwatch`). Inline `just-us-bucket`: [live:
`aws iam get-role-policy`; matches `deploy/aws/staging-stack.yaml`]

```json
{"Statement": [
 {"Effect":"Allow","Action":"s3:PutObject","Resource":"arn:aws:s3:::just-us-staging-<account>/dumps/*"},
 {"Effect":"Allow","Action":"s3:GetObject","Resource":[".../dumps/*",".../seed/*",".../source/*"]},
 {"Effect":"Allow","Action":"s3:ListBucket","Resource":"arn:aws:s3:::just-us-staging-<account>",
  "Condition":{"StringLike":{"s3:prefix":["dumps/*","seed/*","source/*"]}}}]}
```

Shape of the addition under `InstanceRole.Policies` (illustrative):

```yaml
- PolicyName: just-us-operator-mail
  PolicyDocument:
    Version: "2012-10-17"
    Statement:
      - Effect: Allow
        Action: ses:SendEmail
        Resource: !Sub "arn:${AWS::Partition}:ses:${AWS::Region}:${AWS::AccountId}:identity/just-us.fyi"
```

- An **e-mail** identity ARN contains the address (`identity/<address>`), which would have to stay out of the committed
  template (parameter). A domain identity ARN does not. [docs] + [inferred]
- Recipients are restricted by the `ses:Recipients` condition (with `ForAllValues`), which also names an address. [docs]
- **Unverified risk:** in the sandbox, SES is widely reported to authorise `ses:SendEmail` against the verified
  *recipient* identity ARN too, so a sender-only Resource returns `AccessDenied`. [memory] A search today found no
  confirming AWS page. Only a real send from the role settles it.
- `tools/deploy/stack-template.adversarial.test.ts` requires every role action to match `^s3:[A-Za-z]+$` and no
  Resource `"*"`. [repo]
- IAM policy edits update in place; `deploy/laptop/stack.sh` refuses only removal/replacement of `Instance`,
  `ElasticIp`, `Bucket`, and passes `CAPABILITY_IAM`. [repo] + [inferred]

## 4. Data sources, as read by a job on the box

### 4.1 Lookup outcomes (journald)

- `journalctl -t just-us-web --since -7d -o json`: the pino JSON is the string in `MESSAGE`. In `-o json`, "Fields
  larger than 4096 bytes are encoded as null" unless `--all`
  (https://github.com/systemd/systemd/blob/main/man/journalctl.xml). [docs] An `err` stack could exceed that.
  Existing scripts use `-o cat | jq -R 'fromjson?'` (`just-us-logs`). [repo]
- Line: `msg` = `address lookup request finished`, `component` = `web-lookup`. Fields: `level`, `time`, `outcome`,
  `httpStatus`, `durationMs`, and per outcome `benchmark`, `benchmarksTried`, `seat`, `matchCount`, `districtCodes`,
  `legislatorCount`, `rosterComplete`, `err`. [repo] Samples from the real writer run locally [run]:

```json
{"level":30,"time":"2026-12-28T14:24:15.574Z","component":"web-lookup","outcome":"no-match","httpStatus":200,"durationMs":412,"benchmarksTried":["current","census2020"],"msg":"address lookup request finished"}
{"level":30,"time":"2026-12-28T14:24:15.592Z","component":"web-lookup","outcome":"query-rejected","httpStatus":303,"durationMs":1,"msg":"address lookup request finished"}
```

- `outcome` values (20): `resolved`, `no-match`, `ambiguous`, `outside-indiana`, `layer-missing`,
  `placeholder-district`, `invalid-address`, `malformed-form`, `body-too-large`, `unsupported-content-type`,
  `method-redirect`, `method-not-allowed`, `query-rejected`, `rate-limited`, `busy`, `census-unavailable`,
  `census-contract-violation`, `district-reference`, `failed`, `client-gone`. `error` level:
  `census-contract-violation`, `district-reference`, `failed`; `warn`: `layer-missing`. [repo]
- Skew: every deploy's smoke (S6) posts one no-match lookup, `just-us-rate-limit-probe` posts 11 by default, and GETs
  log `method-redirect`/`query-rejected`. These are indistinguishable from visitors in the line. [repo]
- The same identifier carries other lines (pool errors, rate-bucket warning, HTTP client logs), so `msg` is the
  selector. [repo]
- Retention: persistent, 1 G / 3 months, shared by all units. [repo: `journald-just-us.conf`]

### 4.2 `ingest_runs`

Columns: `source`, `scope` (e.g. `federal:bills:119`, `senate:votes:119-2`, `indiana:bills:2026`), `since`,
`started_at`, `finished_at`, `status` (`running|succeeded|failed`), `counts` (jsonb; `just-us-status` reads
`inserted`, `updated`), `watermark`, `error` (free text), `source_modified_at`. [repo] Host read:
`postgres_psql -d "$JUST_US_DATABASE" -tA` (as `just-us-status` does). The journal also has unit failures
(`SYSLOG_IDENTIFIER=just-us-alert`) and `msg: "operational event"` lines. A federal run that exits 3 is a unit success.

### 4.3 QA

- `ingest qa` writes to stdout only: text, or `--json` (`schemaVersion` 1; checks `{id, status: pass|warn|fail,
  observed, expectation}`). It is read-only. Exit 0/1/2/3 (3 = a check failed). [repo]
- **No report is stored.** The daily `just-us-qa.service` text output survives only in the journal
  (`journalctl -u just-us-qa.service`), as multiple lines, not JSON. A job can also re-run
  `just-us-job qa --json` (stdout = one document, logs on stderr). [repo] + [inferred]

### 4.4 Releases

`/srv/just-us/site/releases/<name>/release.json`, `current` symlink, optional `HOLD`. Fields: `formatVersion`,
`releaseName`, `builtAt`, `gitRevision`, `siteOrigin`, `dataVersion`, `htmlPageCount`. Only **5** are kept
(`RELEASES_KEPT`), so a week's builds cannot be counted from disk; `msg: "site release finished"` in the
`just-us-site-release.service` journal records runs. `just-us-status` is human text (`== section` blocks); only the
release block inside it is `jq` output. [repo]

### 4.5 Dumps, disk, memory

- `aws s3 ls "s3://$DUMPS_BUCKET/dumps/daily/"` (root). Observed: one a day at 03:15, about 13.6 MB, e.g.
  `2026-12-28 03:15:11 13618656 justus_production-2026-12-28T081506Z.dump`. [live] Sizes with timestamps also via
  `aws s3api list-objects-v2`. Local copies: `/var/lib/just-us/dumps` (7 kept). [repo]
- `df -h /`, `free -m` (as in `just-us-status`). Point-in-time only; no history is recorded. [repo]

### 4.6 Page views

`page_views_daily` (day, path, status class, referrer host, count) is specified on M2-25's card only; that card is in
research and no schema exists. [repo] 404 paths and referrer hosts are whatever a client sends. [inferred]

## 5. Timer, job placement, failure alert

- Pattern (`deploy/systemd/just-us-<name>.{service,timer}`): `Type=oneshot`, `EnvironmentFile=/etc/just-us/host.env`,
  `ExecStart=/srv/just-us/bin/just-us-<script>`, `After=`/`Requires=docker.service`,
  `OnFailure=just-us-unit-failed@%n.service`, `TimeoutStopSec=90`; timer `Persistent=true`,
  `WantedBy=timers.target`, times in `America/Indiana/Indianapolis`. [repo]
- `install.sh` installs every `deploy/bin/*` and `deploy/systemd/just-us-*` automatically. A new timer is enabled only
  if listed in `TIMERS` in `just-us-deploy`; `tools/deploy/systemd-units.test.ts` pins the list of six timers. [repo]
- **Shape A, all on host:** bash + jq in `deploy/bin` collects (journalctl, psql, `just-us-job qa --json`, `aws s3`,
  `df`, `free`), renders and sends. Tests would be in `tools/deploy` (container tests exist there).
- **Shape B, host collects, container renders:** the host script writes inputs to a root-owned file, mounts it into
  `jobs` (`compose run -v`), the container (new word in `jobs/entrypoint.sh`'s closed vocabulary) renders text to
  stdout, and the host sends. The file must be readable by uid 1000. `just-us-job` has no option to add a mount today.
- In both, the **send happens on the host** as root (fact 1). A TypeScript sender running in the container could not
  reach the role. This bears on the card's "sender interface has a fake". [repo] + [inferred]
- Failure path: non-zero exit → `just-us-unit-failed@<unit>` → `just-us-unit-failed` writes one
  `operationalEvent {kind:"unit-failed", severity:"critical", source:"systemd", subject:<unit>}` line with
  `systemd-cat -t just-us-alert -p err`. No e-mail, webhook or other push exists. [repo]

## 6. Redaction

- The lookup line is built field by field in `lookup-log.ts` (closed vocabulary; never address, matched address, client
  IP, user agent, query or headers). The handler writes exactly one line and passes only the `AddressInput` Secret
  onward. Confirmed by reading `handle-lookup-request.ts`. The one open-ended field is `err` (message, stack,
  context), covered by the hook but not needed for counts. [repo]
- The hook (`redactSerializedLogLine`, applied by `createLogger`) removes location-named keys (`addr*`, `street`,
  coordinates, `zip*`, `postal`) and street-address-shaped substrings. It applies to pino lines only; a digest
  assembled from psql, `page_views_daily` or shell output does not pass through it. `scrubStreetAddresses` is exported
  from `@just-us/shared`. [repo]
- `scrubStreetAddresses` on probe strings [run]:

| Input | Result |
|---|---|
| `1 Nonexistent Fixture Way, Nowhere, IN 46999` (plain, `%20`-encoded, `+`-joined) | redacted |
| `/7890%20N%20500%20W` | redacted |
| `/1-nonexistent-fixture-way-nowhere-in-46999` | **unchanged** |
| `46999` | **unchanged** |
| IPv4 / IPv6 literals | **unchanged** |
| `api_key=…`, `X-API-KEY: …` | **unchanged** |
| `someone@example.com` | **unchanged** |

  Key removal also did not cover `clientIp` or `apiKey` (`ipAddr` is removed). So the card's "never an address, IP or
  API key" is not provided by the existing hook for IPs and keys.
- Fixtures: `packages/shared/src/logging/fixtures/` holds only `bill-title-samples.json`; there is **no no-match
  address there**. The invented address exists as `NO_MATCH_ADDRESS` in `deploy/bin/just-us-smoke` and
  `just-us-rate-limit-probe` (`…, Nowhere, IN 46999`), and as `'1 Nonexistent Fixture Way, Indianapolis, IN 46204'`
  in `packages/geo/src/testing/geocoder-fixture-addresses.ts` with recorded Census responses under
  `packages/geo/src/census/fixtures/`. [repo]

## 7. The recipient

- `ACME_EMAIL=` is a key in the **committed** `deploy/inputs.env` (empty). `install.sh` copies `inputs.env` and
  `host.env.example` into `/etc/just-us/host.env` (0644, root) only when that file does not exist; afterwards it is
  edited on the box (runbook line 81 sets `ACME_EMAIL` there). [repo]
- So on the existing box a new key must be added by hand (SSM session) or by a script; `inputs.env` must not carry it.
- `just-us-write-secrets` writes the three 0600 env files from a fixed list. It refuses existing files without
  `--rotate-keys`, and `--rotate-keys` rewrites `jobs.env` with only its known keys (and requires both API keys again),
  so a hand-added key in `jobs.env` would be lost. It does not write `host.env` today. [repo]
- `host.env` is world-readable on the box and is sourced into every host script and into Caddy's environment. [repo]

## 8. Gaps and risks

- Not observed: a real journal line or `-o json` envelope from the box; any SES/SNS send; the sandbox IAM behaviour
  (section 3); deliverability; the box's AWS CLI version (snap; the laptop has 1.34.2).
- The week's lookup counts include smoke and probe traffic and depend on journal retention.
- "Releases built" and "QA status over the week" have no durable store; only the journal.
- A digest is the first place visitor-controlled text (paths, referrers) leaves the box by e-mail.
- If SES is the send path and the send fails, the only trace is on the box that failed to reach the operator.
- SES can return `MessageId` without delivering; bounces and suppression are not surfaced anywhere on the box.
