/**
 * M2-29 tester: the card images and icons drawn inside the jobs image (no system fonts, no network),
 * twice, in two containers. Both runs must match each other, the hashes recorded on the laptop and
 * the committed icons. Skipped when Docker or just-us-jobs:local is not available. The worktree's
 * sources are mounted over the image's, so the image supplies only Node and the Linux packages.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT, readRepositoryFile } from './deploy-files.js';

const JOBS_IMAGE = 'just-us-jobs:local';
const CALL_TIMEOUT_MS = 120_000;
const available =
  spawnSync('docker', ['image', 'inspect', JOBS_IMAGE], { stdio: 'ignore' }).status === 0;

const RENDER_SCRIPT = `
import { createHash } from 'node:crypto';
import { PAGE_TYPE_NAMES } from './packages/web/src/server/page-types.ts';
import { SHARE_CARDS, shareImagePath } from './packages/web/src/server/share/share-cards.ts';
import { loadBodyFontOutliner } from './packages/web/src/server/share-image/glyph-outlines.ts';
import { renderShareImage } from './packages/web/src/server/share-image/render-share-image.ts';
import { renderSiteIcons } from './packages/web/src/server/share-image/render-site-icons.ts';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const outliner = loadBodyFontOutliner();
const cards = {};
for (const pageType of PAGE_TYPE_NAMES) {
  const content = { label: SHARE_CARDS[pageType].label, siteHost: process.env.CARD_HOST };
  cards[shareImagePath(pageType)] = hash(await renderShareImage(outliner, content));
}
const icons = {};
for (const [name, bytes] of await renderSiteIcons(outliner)) icons[name] = hash(bytes);
console.log(JSON.stringify({ cards, icons }));
`;

interface Rendered {
  readonly cards: Readonly<Record<string, string>>;
  readonly icons: Readonly<Record<string, string>>;
}

function renderInContainer(cardHost: string): Rendered {
  const mount = (path: string): readonly string[] => [
    '-v',
    `${join(REPOSITORY_ROOT, path)}:/app/${path}:ro`,
  ];
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      'none',
      ...mount('packages/web/src'),
      ...mount('packages/shared/src'),
      '-e',
      `CARD_HOST=${cardHost}`,
      '-w',
      '/app',
      '--entrypoint',
      'node',
      JOBS_IMAGE,
      '--conditions=development',
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      RENDER_SCRIPT,
    ],
    { encoding: 'utf8', timeout: CALL_TIMEOUT_MS },
  );
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}') as Rendered;
}

/** Every `"/share/…": "<sha256>"` pair of the recorded file, at whatever depth it sits. */
function recordedCardHashes(): readonly string[] {
  const recorded = readRepositoryFile(
    'packages/web/src/server/share-image/fixtures/share-image-hashes.json',
  );
  return [...recorded.matchAll(/"([0-9a-f]{64})"/g)].map((match) => match[1] ?? '').toSorted();
}

describe.skipIf(!available)('share images in the jobs image (M2-29)', () => {
  it(
    'two containers give the same bytes, equal to the recorded cards and the committed icons',
    () => {
      // The recorded hashes were drawn with this host (share-image-hashes.json, siteHost).
      const first = renderInContainer('just-us.fyi');
      expect(renderInContainer('just-us.fyi')).toEqual(first);
      expect(Object.values(first.cards).toSorted()).toEqual(recordedCardHashes());
      const publicDirectory = join(REPOSITORY_ROOT, 'packages/web/public');
      const committed = Object.fromEntries(
        readdirSync(publicDirectory).map((name) => [
          name,
          createHash('sha256')
            .update(readFileSync(join(publicDirectory, name)))
            .digest('hex'),
        ]),
      );
      expect(first.icons).toEqual(committed);
    },
    CALL_TIMEOUT_MS * 2,
  );
});
