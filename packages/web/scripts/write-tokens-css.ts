/**
 * `just web-tokens`: writes src/styles/tokens.css from src/design/design-tokens.ts. Idempotent.
 */
import { writeFile } from 'node:fs/promises';
import { DARK_TOKENS, LIGHT_TOKENS } from '../src/design/design-tokens.js';
import { renderTokensCss } from '../src/design/render-tokens-css.js';
import { TOKENS_CSS_PATH } from '../src/design/tokens-css-path.js';
import { runWebScript } from './run-web-script.js';

runWebScript(async () => {
  await writeFile(TOKENS_CSS_PATH, renderTokensCss(LIGHT_TOKENS, DARK_TOKENS), 'utf8');
  console.error(`wrote ${TOKENS_CSS_PATH}`);
});
