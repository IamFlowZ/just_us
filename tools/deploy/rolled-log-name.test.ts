/**
 * The host script stages only the names the fold accepts (M2-25 review). The pattern exists twice, in bash and
 * in TypeScript; when they disagree, files wait in the staging directory for ever or are set aside unread.
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ROLLED_LOG_FILE_NAME } from '../../packages/ingest/src/page-views/rolled-log-directory.js';
import { readRepositoryFile } from './deploy-files.js';

const bashPattern =
  /^ROLLED_LOG_NAME_PATTERN='([^']+)'$/m.exec(
    readRepositoryFile('deploy/bin/just-us-lib.sh'),
  )?.[1] ?? '';

function bashAccepts(name: string): boolean {
  const script = '[[ "$1" =~ $2 ]]';
  return spawnSync('bash', ['-c', script, 'bash', name, bashPattern]).status === 0;
}

describe('the rolled-log name in bash and in the fold', () => {
  it('is the same expression', () => {
    expect(bashPattern).toBe(ROLLED_LOG_FILE_NAME.source.replaceAll(String.raw`\d`, '[0-9]'));
  });

  it.each([
    ['access-2026-12-29T00-00-00.002-time.log', true],
    ['access-2026-12-29T13-05-59.120-size.log', true],
    ['access.log', false],
    ['access-copy-1.log', false],
    ['access-2026-12-29T00-00-00.002-time.log.gz', false],
    ['access-2026-12-29T00-00-00.002-time.log.~1~', false],
    ['access-2026-12-29T00-00-00.002-.log', false],
    ['old-access-2026-12-29T00-00-00.002-time.log', false],
  ])('%s: %s in both', (name, accepted) => {
    expect(ROLLED_LOG_FILE_NAME.test(name)).toBe(accepted);
    expect(bashAccepts(name)).toBe(accepted);
  });
});
