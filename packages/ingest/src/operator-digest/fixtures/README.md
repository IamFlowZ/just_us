# Operator digest fixtures: DERIVED, not recorded on the box

The staging box was not contacted (M2-26, 2026-12-28). Replace these with recordings when somebody next has a session.

- `*.ndjson`: the log lines were written by the real writers (`packages/web/src/server/lookup/lookup-log.ts`, the
  messages of `packages/web/scripts/release-site.ts`, the shapes in `deploy/bin/just-us-lib.sh` and `just-us-unit-failed`) with
  invented values and times. They were then put into a journal with `systemd-journal-remote` and read back with the exact
  `journalctl` options of `deploy/bin/just-us-digest` on Ubuntu 24.04 (systemd 255, the box's release). So the envelope is
  journalctl's own output; the entries are not the site's traffic.
- `disk.txt`, `memory.txt`: recorded output of the script's `df` and `free` commands in that container.
- `dumps.json`: the shape of `aws s3api list-objects-v2 --query ... --output json`; names and times follow the nightly
  dump, sizes are invented around the one observed in `docs/research/M2-26-weekly-operator-digest.md` §4.5.
- `failed-units.txt`, `window.json`: written by hand after `systemctl --failed --plain --no-legend` and the script.
