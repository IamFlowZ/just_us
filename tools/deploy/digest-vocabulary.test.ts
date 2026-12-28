/**
 * Words the operator digest (packages/ingest) shares with code it cannot import: packages/web and the host
 * scripts (M2-26 §3.3). When one side changes alone, the digest would silently count nothing.
 */
import { describe, expect, it } from 'vitest';
import { DIGEST_EXIT_CODES, DIGEST_FILE_NAME } from '../../packages/ingest/src/commands/digest.js';
import { DIGEST_CAPTURES } from '../../packages/ingest/src/operator-digest/captures.js';
import {
  OUR_UNIT_NAMES,
  toReleaseName,
  toUnitName,
} from '../../packages/ingest/src/operator-digest/digest-text.js';
import { LOOKUP_OUTCOME_GROUPS } from '../../packages/ingest/src/operator-digest/lookup-outcome-groups.js';
import {
  LOOKUP_REQUEST_FINISHED_MESSAGE,
  SYNTHETIC_LOOKUPS_FINISHED_MESSAGE,
} from '../../packages/ingest/src/operator-digest/sections/lookups.js';
import {
  RELEASE_FAILED_MESSAGE,
  RELEASE_FINISHED_MESSAGE,
} from '../../packages/ingest/src/operator-digest/sections/releases.js';
import { listRepositoryDirectory, readRepositoryFile } from './deploy-files.js';

const digestScript = readRepositoryFile('deploy/bin/just-us-digest');

describe('words shared with packages/web', () => {
  it('knows exactly the lookup outcomes the site logs', () => {
    const source = readRepositoryFile('packages/web/src/server/lookup/lookup-outcome.ts');
    const list = /LOOKUP_OUTCOME_KINDS = \[([^\]]*)\]/.exec(source)?.[1] ?? '';
    const kinds = [...list.matchAll(/'([a-z-]+)'/g)].map((match) => match[1]);
    expect(kinds.length).toBeGreaterThan(0);
    expect(Object.keys(LOOKUP_OUTCOME_GROUPS).toSorted()).toEqual(kinds.toSorted());
  });

  it('matches the messages the site and the release job log', () => {
    expect(readRepositoryFile('packages/web/src/server/lookup/lookup-log.ts')).toContain(
      `LOOKUP_REQUEST_FINISHED_MESSAGE = '${LOOKUP_REQUEST_FINISHED_MESSAGE}'`,
    );
    const releaseSite = readRepositoryFile('packages/web/scripts/release-site.ts');
    expect(releaseSite).toContain(`RELEASE_SITE_LOG_MESSAGE = '${RELEASE_FINISHED_MESSAGE}'`);
    expect(releaseSite).toContain(`RELEASE_SITE_FAILED_LOG_MESSAGE = '${RELEASE_FAILED_MESSAGE}'`);
  });

  it('accepts the release names the release job makes', () => {
    expect(readRepositoryFile('packages/web/scripts/site-release/release-names.ts')).toContain(
      String.raw`RELEASE_NAME_PATTERN: RegExp = /^\d{8}T\d{6}Z-[0-9a-f]{7}$/`,
    );
    expect(toReleaseName('20261219T221500Z-1a2b3c4')).not.toBeNull();
  });
});

describe('words shared with the host scripts', () => {
  it('reads exactly the captures just-us-digest writes', () => {
    const written = [
      ...[...digestScript.matchAll(/^capture ([a-z.-]+) /gm)].map((match) => match[1]),
      /"\$scratch\/in\/(window\.json)"$/m.exec(digestScript)?.[1],
    ];
    expect(written.toSorted()).toEqual(Object.values(DIGEST_CAPTURES).toSorted());
  });

  it('agrees on the output file and the exit code of an incomplete digest', () => {
    expect(digestScript).toContain(`digest="$scratch/out/${DIGEST_FILE_NAME}"`);
    expect(digestScript).toContain(`readonly INCOMPLETE_STATUS=${DIGEST_EXIT_CODES.incomplete}\n`);
  });

  it('matches the line the smoke check and the probe leave in the journal', () => {
    expect(readRepositoryFile('deploy/bin/just-us-lib.sh')).toContain(
      `{"msg":"${SYNTHETIC_LOOKUPS_FINISHED_MESSAGE}","statuses":"%s"}`,
    );
    for (const script of ['just-us-smoke', 'just-us-rate-limit-probe']) {
      expect(readRepositoryFile(`deploy/bin/${script}`)).toMatch(/^record_synthetic_lookups /m);
    }
  });

  it('prints every unit name we install', () => {
    const units = listRepositoryDirectory('deploy/systemd').filter((name) =>
      /^just-us-[^@]*\.(?:service|timer)$/.test(name),
    );
    expect(units.toSorted()).toEqual([...OUR_UNIT_NAMES].toSorted());
    for (const unit of units) {
      expect(toUnitName(unit, 100)).toBe(unit);
      const failureUnit = `just-us-unit-failed@${unit}.service`;
      expect(toUnitName(failureUnit, 100)).toBe(failureUnit);
    }
  });
});
