/**
 * `just web-icons`: writes the icon set and the web manifest to public/ from the site's own font
 * (M2-29). Idempotent: unchanged inputs give unchanged bytes.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadBodyFontOutliner } from '../src/server/share-image/glyph-outlines.js';
import { renderSiteIcons } from '../src/server/share-image/render-site-icons.js';
import { runWebScript } from './run-web-script.js';

const PUBLIC_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url));

runWebScript(async () => {
  await mkdir(PUBLIC_DIRECTORY, { recursive: true });
  for (const [fileName, bytes] of await renderSiteIcons(loadBodyFontOutliner())) {
    await writeFile(join(PUBLIC_DIRECTORY, fileName), bytes);
    console.error(`wrote public/${fileName} (${bytes.byteLength} bytes)`);
  }
});
