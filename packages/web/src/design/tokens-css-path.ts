import { fileURLToPath } from 'node:url';

/** Absolute path of the generated, committed stylesheet that holds the colour tokens. */
export const TOKENS_CSS_PATH = fileURLToPath(new URL('../styles/tokens.css', import.meta.url));
