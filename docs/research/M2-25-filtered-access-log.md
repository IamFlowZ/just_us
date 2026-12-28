# M2-25: filtered Caddy access log (research)

Date: 2026-12-28. No request was made to the staging box. No database query was made.

**How facts are tagged**
- **[live]**: run locally in `caddy:2.11.9-alpine` (`caddy version` = `v2.11.9`, the tag in `deploy/compose.local.yml`), Colima,
  probed with `curl -sk`. Colima was started for this and stopped afterwards.
- **[code]**: read in this checkout.
- **[docs]**: from a URL.
- **[unverified]**: inference or not tested.

The box installs `caddy` from the Cloudsmith apt repo with no version pin (`deploy/install/install.sh`, `ensure_packages`) **[code]**.
The box's actual Caddy version is **[unverified]**.

## Summary

1. A per-site `log <name> { output file …; format filter {…} }` block works. IP, UA, cookie, auth, referrer header, body, TLS and response headers can all be left out **[live]**.
2. There is no "keep hostname only" filter. A `map` on `{header.Referer}` plus `log_append`, with `request>headers delete`, wrote only the hostname **[live]**. A `regexp` filter is the other primitive.
3. The `query` filter only acts on **named** parameters (no wildcard). `request>uri regexp` can cut everything from `?` onward **[live]**.
4. Cutting at a literal `?` does **not** cut an encoded one: `/lookup/results%3Faddress=…` was logged whole **[live]**. A pattern `(?i)(\?|%3f).*$` removed it **[live]**.
5. The redirects and the TRACE 405 are each logged, with the **original** request URI. They guarantee nothing about what is logged. Any address typed into a path (e.g. `/1%20Main%20St`) is logged as a 404 line **[live]**.
6. POST bodies are not logged; only a `bytes_read` count, which can be deleted **[live]**.
7. `caddy validate` **creates the log file**, owned by the user running it **[live]**. `install.sh` runs `caddy validate` as root on every converge.
8. Renaming the live log does not make Caddy reopen it, even after `caddy reload --force`: writes follow the renamed file. A restart reopens **[live]**.
9. `roll_at` rotates on a timer even with no traffic, and creates zero-byte rolled files; rolled files are gzip by default **[live]**.
10. Default file mode is `0600`; the jobs container runs as uid 1000 (`USER node`) with `cap_drop: [ALL]` and has no log volume today **[live / code]**.
11. A filtered line averaged about 255 bytes **[live]**: 10,000 requests/day is about 2.6 MB/day.
12. `Referrer-Policy: no-referrer` on our pages also removes the Referer on **same-site** navigation, so internal clicks and direct visits both have no referrer **[docs]**.
13. With the User-Agent removed, bot and human requests cannot be told apart later. `/_astro/*` and crawler requests are logged like any other.
14. `ingest_runs.source` is a `NOT NULL` Postgres enum with no value that describes a page-view fold **[code]**.
15. Two methodology statements become false, not one: `NO_COOKIES_SENTENCE` and "our web server does not log visits…" **[code]**.

## 1. Caddy 2.11 access-log filtering

### Syntax **[docs]** https://caddyserver.com/docs/caddyfile/directives/log
- `log [<logger_name>]` takes `hostnames`, `no_hostname`, `output`, `format`, `level`, `sampling`. Without `hostnames` it applies to the site block's addresses.
- Filters: `delete`, `rename`, `replace`, `ip_mask`, `query`, `cookie`, `set_cookie`, `regexp`, `hash`, plus the `append` encoder. Nested fields use `>`; `ts`, `level`, `logger`, `msg` cannot be filtered.
- `ip_mask` and `hash` exist. The card excludes unique-visitor estimates.
- File output: `roll_size` (default 100MiB), `roll_interval`, `roll_minutes`, `roll_at`, `roll_disabled`, `roll_uncompressed`, `roll_local_time`, `roll_keep` (default 10), `roll_keep_for` (default 90 days), `backup_time_format`, `mode`. "Changes to file output options take effect only after a server restart" (tool summary of the page).
- Skipping requests is the `log_skip` directive. It was not tested.
- `query` filter source: actions are only `delete <param>`, `replace <param> <value>`, `hash <param>` **[docs]** https://raw.githubusercontent.com/caddyserver/caddy/v2.11.0/modules/logging/filters.go

### Configuration that was probed **[live]** (a test shape, not the repo's file)

```caddyfile
log access {
	output file /logs/access.log {
		mode 0640
		roll_size 10MiB
		roll_keep 3
		roll_keep_for 48h
	}
	format filter {
		wrap json
		fields {
			request>remote_ip delete
			request>remote_port delete
			request>client_ip delete
			request>headers delete
			request>tls delete
			request>uri regexp \?.*$ ""
			resp_headers delete
			user_id delete
			bytes_read delete
		}
	}
}
map {header.Referer} {referrer_host} {
	~^https?://(?:[^/?#@]*@)?([A-Za-z0-9.-]+) "${1}"
	default ""
}
log_append referrer_host {referrer_host}
```

`request>headers delete` removes User-Agent, Cookie, Authorization, Referer and X-Forwarded-For in one rule (an allow-nothing form).

### Lines written **[live]** (client sent UA, Cookie, Authorization, XFF, `Referer: https://user:pw@www.google.com:443/search?q=…`, and queries; none of those values appeared except the hostname)

```json
{"level":"info","ts":1798467820.9269907,"logger":"http.log.access.access","msg":"handled request","request":{"proto":"HTTP/2.0","method":"GET","host":"localhost:18443","uri":"/"},"duration":0.002605211,"size":12,"status":200,"referrer_host":"www.google.com"}
{"level":"error","ts":1798467820.999938,"logger":"http.log.access.access","msg":"handled request","request":{"proto":"HTTP/2.0","method":"POST","host":"localhost:18443","uri":"/lookup/results"},"duration":0.000472102,"size":4,"status":503,"referrer_host":""}
{"level":"info","ts":1798467821.136062,"logger":"http.log.access.access","msg":"handled request","request":{"proto":"HTTP/1.1","method":"GET","host":"localhost","uri":"/p"},"duration":0.000028008,"size":0,"status":308}
```

- `duration` is in seconds; `ts` is a Unix float; `host` includes a port if the client sent one.
- The third line is the automatic HTTP to HTTPS redirect. It goes to the same file and has **no** `referrer_host` key.
- 5xx lines have `level: "error"`.
- `referrer_host` is `""` for a missing or unparsable Referer. It is attacker-controlled: `https://1-Main-St.example/x` was stored as `1-Main-St.example`. Non-http referrers (`android-app://…`) and bracketed IPv6 hosts give `""` with this pattern **[unverified]**.
- Without any filter, Caddy already writes `"Cookie":["REDACTED"]` and `"Authorization":["REDACTED"]`, but writes IP, port, User-Agent, X-Forwarded-For and the full `uri` with query **[live]**.

### Global versus site log **[live]**, `caddy adapt`
- The global `log default` block gets `"exclude":["http.log.access.access","http.stdlib"]` added: site access lines do not also go to journald.
- A request whose Host matches no site goes to the **default** logger (stderr/journald) as `"logger":"http.log.access","msg":"NOP"`, with `uri` and headers removed by the existing global filter; `request.tls.server_name` remains.
- No access line or error text containing a probe secret appeared on stderr.

### Redirects and the `error` 405 **[live]**

| Request | Status | Logged `uri` with the regexp filter |
|---|---|---|
| `GET /lookup/results?address=X` | 303 | `/lookup/results` |
| `TRACE /lookup/results?x=X` | 405 | `/lookup/results` |
| `GET /foo/?a=X` | 308 | `/foo/` |
| `www` host, `/x?address=X` | 308 | `/x` |
| `GET /lookup/results%3Faddress=X` | 404 | `/lookup/results%3Faddress=X` (kept whole) |
| `GET /1%20Main%20St` | 404 | `/1%20Main%20St` |

`Location` response headers are absent because `resp_headers` was deleted.

## 2. Can a URI carry an address?

- `request>uri` is one string (path plus query) **[live]**. A filter can cut it before the line is written, so no query has to reach disk.
- The redirects do not protect the log: each redirected request is itself logged first-hand with its original URI **[live]**.
- The odd-path guards in `deploy/caddy/Caddyfile` (`@wwwOddPath`, `@oddTrailingSlash`) change the `Location`, not the logged URI.
- The app's own forms POST the address (M2-09) **[code]**, so the site itself generates no URL holding one. A person, a bot or a third-party link can still request any path or query.
- For `/lookup/results` exactly, the AC "no address in any field" holds with the query stripped. For `/lookup/results%3F…`, `/lookup/results/…`, `/lookup;…`, `/lookup&address=…` or any arbitrary path, the text is in the path. Only the `%3F` case was tested against a stripping pattern.
- Bodies: not logged **[live]** (`--data address=…` appeared nowhere).
- Other fields carrying client-chosen text: `host`, `method`, `proto`, `referrer_host`.

## 3. The nightly fold job

### Existing pattern **[code]**
- `deploy/systemd/just-us-<name>.{service,timer}`: `Type=oneshot`, `EnvironmentFile=/etc/just-us/host.env`, `ExecStart=/srv/just-us/bin/just-us-job <word> …`, `OnFailure=just-us-unit-failed@%n.service`. Timers use `OnCalendar=… America/Indiana/Indianapolis` or `UTC`, with `Persistent=true` (a missed run fires once at boot).
- `just-us-job` runs `compose --profile jobs run --rm -T --no-deps jobs "$@"`. `deploy/jobs/entrypoint.sh` has a closed vocabulary (`ingest|qa|migrate|web-role|release-site`; anything else exits 2), so a new word is a change there and in the usage lines.
- Jobs stdout/stderr land in journald under the unit name (`logging.driver: none`).
- `install.sh` copies `deploy/systemd/just-us-*` and runs `systemd-analyze verify`. Which timers it enables was not traced here **[unverified]**.
- `jobs` mounts only `${JUST_US_SITE_DIR:-/srv/just-us/site}:/app/site`. A host log directory needs a volume entry in `compose.yml` or `compose.staging.yml`.
- Local stack: Caddy is a container in `compose.local.yml`; on the box it is a host process. The log path differs between the two.

### Permissions and ownership
- Caddy unit (upstream): `User=caddy`, `Group=caddy`, `ProtectSystem=full`, `PrivateTmp=true`, `ExecReload=… caddy reload --config /etc/caddy/Caddyfile --force` **[docs]** https://raw.githubusercontent.com/caddyserver/dist/master/init/caddy.service . The apt package is assumed to ship the same unit **[unverified]**. `ProtectSystem=full` leaves `/var/log` writable.
- Files were created `0600` by default and `0640` with `mode 0640`; rolled files kept the mode **[live]**.
- For uid 1000 to read and delete files written by `caddy`, group or other read on the file and write on the **directory** are needed. `cap_drop: [ALL]` removes root's bypass. The ownership of `/var/log/caddy` on the box is **[unverified]**.
- `caddy validate` with a file output exited 0 and left a 0-byte `access.log` owned by the invoking user (`root`, mode 0640) **[live]**. `verify_and_reload` in `install.sh` runs `caddy validate` as root before restarting or reloading Caddy. A root-owned file would be unopenable by the `caddy` user (the failure itself was not reproduced). The repo's `deploy/check` and `deploy/laptop/deploy-check.sh` may also validate the Caddyfile; not read.

### Rotation behaviour **[live]**
- Rolled names: `access-2026-12-28T14-24-09.953-size.log`; time rolls end `-time.log` or `-time.log.gz`. The stamp is the roll instant (UTC in the container), and the file holds what was written **before** it.
- `roll_at HH:MM …` and `roll_interval 24h` are accepted; adapted JSON has `"roll_at":["00:00"]`, `"roll_interval":86400000000000`, `"roll_gzip":false` (for `roll_uncompressed`), `"roll_keep_days":2` (for `roll_keep_for 48h`: whole days).
- `roll_at` fired with no new writes. A second scheduled roll with nothing written produced a 0-byte rolled file.
- `mv access.log moved.log`, then requests: lines kept going to `moved.log`, also after `caddy reload` and `caddy reload --force`. After a restart, a new live file was created. Consequence: deleting or renaming the **live** file loses or misplaces lines until a restart; rolled files are closed and were not written again.
- Not tested: behaviour across a restart that spans a scheduled roll time; whether `roll_keep`/`roll_keep_for` pruning happens without a roll; gzip timing relative to a concurrent reader.
- Disk bound: in principle `roll_size × (roll_keep + 1)`; whether Caddy's pruning counts files that a job has renamed (different name pattern) is **[unverified]**.

### Idempotency facts
- A rolled file's contents do not change, and each line has its own `ts`, so day keys can come from `ts` rather than the file name. The day boundary depends on the time zone chosen; existing timers mix Indiana time and UTC.
- A time roll at Indiana midnight needs `roll_local_time` plus the host's time zone, or a UTC offset that moves with DST. The box's time zone is **[unverified]** (not set by `install.sh` as far as read).
- Crash window: a fold that commits counts and dies before removing the file would see the same file again.

### Volume and disk
- 255 bytes per line average over 12 probe lines **[live]**; long paths add their length.

| requests/day (incl. assets) | raw bytes/day |
|---|---|
| 1,000 | 0.26 MB |
| 10,000 | 2.6 MB |
| 100,000 | 26 MB |

- A local `packages/web/dist/client` holds 6,412 `index.html` files **[live, `find`]**; one full crawl of them is about 1.8 MB of log. Actual traffic is unknown.
- Volume is 30 GiB by default (`staging-stack.yaml`, `VolumeSizeGiB`) **[code]**. "20 GiB free" (S13) was supplied in the task; the S13 result cell in `ec2-staging-runbook.md` is blank, so it was not confirmed.
- journald is capped at `SystemMaxUse=1G`; that cap does not apply to Caddy's own files.

## 4. Schema conventions **[code]**
- Latest migration `0005_term_date_sources`; the next number is `0006`.
- Table helpers in `packages/db/src/schema/column-helpers.ts`: `surrogateKeyColumn()` (`id uuid … gen_random_uuid()`, "the surrogate key of every table"), `createdAtColumn`, `updatedAtColumn`, `timestamptzColumn`, `removedAtColumn` (set only by loaders when a row vanishes from its source). Calendar days use `date('…_on')`. Composite primary keys exist on join tables.
- `removed_at` is about rows vanishing from a source. An aggregate count has no source row set; no existing table is an aggregate.
- Every table must be listed in `TABLE_ACCESS` (`table-access.ts`); `table-access.test.ts` fails otherwise, and checks private tables against the migrations' `REVOKE` list.
- Migration `0004` runs `ALTER DEFAULT PRIVILEGES … GRANT SELECT ON TABLES TO justus_web_reader`, so a new table is readable by the web role **by default**; a private one needs a `REVOKE` in its migration. The web build renders no counts per the card, so it needs no grant. `justus_web` gets access only through `justus_web_reader`.
- `ingest_runs`: `source` is `source_system NOT NULL` with values `congress_gov, house_clerk, senate_gov, openstates, congress_legislators, census_geocoder, manual`; `scope` text; `status` `running|succeeded|failed`; `counts` jsonb typed `IngestRunCounts`. `just-us-status` lists the last ten rows regardless of source.
- A new table is inside the nightly `pg_dump` **[unverified for exclusions; `just-us-dump` not read]**.

## 5. Methodology copy **[code]** `packages/web/src/server/methodology/`
- `methodology-copy.ts:77-78`: `NO_COOKIES_SENTENCE = 'The site uses no cookies, no ads, no analytics, and no outside scripts or fonts.'`
- Used once, `methodology-copy.ts:220`, in section `privacy`: ``paragraph(`${NO_COOKIES_SENTENCE} Every page works without JavaScript.`)``.
- Line 217, same section: "Apart from lookups, our web server does not log visits. It does not record IP addresses or which pages people view."
- Pins:
  - `methodology-copy.test.ts:218-222`: privacy text contains `NO_COOKIES_SENTENCE` (tied to no-`Set-Cookie` tests in `lookup-response.test.ts` and `lookup-route.integration.test.ts`).
  - `methodology-route.a11y.test.ts:125-127`: built HTML contains it.
  - `packages/web/src/methodology-claims.adversarial.test.ts:101-108`: asserts "no access log in Caddy": the global block deletes `remote_ip, client_ip, uri, headers`, and **the site block has no line starting with `log`**. This test fails as soon as a site `log` directive exists (the pattern `^\s*log\b` does not match `log_append` or `log_skip`).
  - No other copy-parity check of these sentences was found by grep in `packages/web/src` and `packages/web/scripts`; `docs/design/M2-03-methodology-page.md` quotes the sentence (§ item 7).
- Limits (`packages/web/src/testing/plain-language.ts`): `MAX_WORDS_PER_SENTENCE = 25`, `MAX_MEAN_WORDS_PER_SENTENCE = 16` (page mean), `BANNED_IDIOMS`, `JUDGEMENT_WORDS` (includes `good`, `should`, `trusted`), `BRITISH_SPELLINGS`.

## 6. Referrers
- `no-referrer`: the header is omitted for all requests made from our pages, same-origin included **[docs]** https://www.w3.org/TR/referrer-policy/ §3.1. So our pages leak nothing outward, and internal navigation arrives with no Referer.
- Inbound requests carry whatever the **referring** site's policy says; ours does not affect them.
- Chrome, Firefox and Edge default to `strict-origin-when-cross-origin` (origin only across sites); Safari's default is similar with differences **[docs]** https://web.dev/articles/referrer-best-practices . A site can set a looser policy and send a full URL.
- Search engines: `curl -sI` on 2026-12-28 showed `referrer-policy: origin` on duckduckgo.com; google.com and bing.com showed no such header (they may set a meta tag) **[live / unverified]**. "Search engines send only the origin" follows from the browser default but was not proven per engine. Keeping only the hostname gives the same result either way.

## Gaps and risks
- Box Caddy version, `/var/log/caddy` ownership, box time zone, and real traffic are unverified.
- AC 1 as worded ("no … query string") is met by a URI filter; "no address in any field" cannot be met for arbitrary paths by query stripping alone. What the fold keeps for unknown paths (404s) decides whether such text survives into `page_views_daily` and the dumps. The raw file holds it until removed.
- AC 4 ("never contain … the no-match fixture address"): the existing smoke sends that address as a POST body and, in S4, as a percent-encoded **query**; neither reaches a logged field with the tested filter.
- The goal's "referrer host" is client-supplied text and can spell anything.
- Without a UA, counts include crawlers, monitors and the smoke script (the compose healthcheck calls Node directly, not Caddy).
- The card's AC 1 names "adapted Caddy JSON": the adapted shape is `logging.logs.<name>.{writer,encoder.fields,include}` and `apps.http.servers.<srv>.logs.logger_names.{host: [name]}` **[live]**. The `map`/`log_append` pieces are handlers inside the routes.
- `install.sh` + `caddy validate` as root (section 3) is a deploy-time failure risk that a container test running as root would not reveal.
- File output option changes need a Caddy restart **[docs]**; `install.sh` only reloads on a Caddyfile-only change **[code]**.
