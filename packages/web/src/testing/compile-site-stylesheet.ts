/**
 * Compiles src/styles/global.css as the site build does (Tailwind through Vite, fonts included),
 * in memory. Vitest replaces CSS imports with empty modules, so a browser test that lays out a
 * component with its real styles needs this; it takes about a second and no database.
 */
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { build } from 'vite';

const WEB_PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SITE_STYLESHEET = fileURLToPath(new URL('../styles/global.css', import.meta.url));

/** The compiled stylesheet and the files it refers to, by URL path ('/assets/x.woff2'). */
export interface CompiledSiteStylesheet {
  readonly stylesheetPath: string;
  readonly files: ReadonlyMap<string, string | Uint8Array>;
}

export async function compileSiteStylesheet(): Promise<CompiledSiteStylesheet> {
  const result = await build({
    root: WEB_PACKAGE_ROOT,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    plugins: [tailwindcss()],
    build: { write: false, rollupOptions: { input: SITE_STYLESHEET } },
  });
  if (Array.isArray(result) || !('output' in result)) {
    throw new Error('compiling global.css: expected one build output');
  }
  const files = new Map(
    result.output.flatMap((file) =>
      file.type === 'asset' ? [[`/${file.fileName}`, file.source] as const] : [],
    ),
  );
  const stylesheetPath = [...files.keys()].find((path) => path.endsWith('.css'));
  if (stylesheetPath === undefined) {
    throw new Error('compiling global.css: the build wrote no stylesheet');
  }
  return { stylesheetPath, files };
}
