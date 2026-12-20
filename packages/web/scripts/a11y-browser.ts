/**
 * `just a11y-browser` (optional; joins `check` from M2-06): the checks that need a real browser.
 * Serves dist/client with node:http, visits one page per page type in headless Chromium, and
 * fails on any axe violation in light and dark (colour contrast and target size on), on
 * horizontal scrolling at a 320 px viewport (WCAG 1.4.10 reflow), or on a running animation under
 * prefers-reduced-motion.
 *
 * With `--lookup-origin <url>` it also checks the lookup's on-demand states (M2-09 §8.1) against a
 * running fixture server: the form submitted as a browser without JavaScript and with it (resolved,
 * no match, invalid), an empty submit moving focus to the error summary, and a valid submit
 * announcing the pending text. The fixture server is the one lookup-route.integration.test.ts runs:
 *   astro build --config astro.lookup-fixture.config.ts --outDir .integration-builds/browser
 *   HOST=127.0.0.1 PORT=4600 LOOKUP_FIXTURE_SCENARIO=normal WEB_DATABASE_URL=… node scripts/serve-web.ts .integration-builds/browser
 *   a11y-browser.ts .integration-builds/browser/client --lookup-origin http://127.0.0.1:4600
 * Each submitted state costs one lookup (four of the server's ten per minute).
 */
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { AxeBuilder } from '@axe-core/playwright';
import { NO_MATCH_FIXTURE, STATEHOUSE_FIXTURE } from '@just-us/geo/testing';
import { type Browser, chromium, type Page } from 'playwright';
import { z } from 'zod';
import { classifyBuiltPage, type PageTypeName } from '../src/server/page-types.js';
import { listBuiltPagePaths, readBuiltSite } from './built-site.js';
import { runWebScript } from './run-web-script.js';

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const REFLOW_VIEWPORT = { width: 320, height: 800 } as const;
const DESKTOP_VIEWPORT = { width: 1280, height: 900 } as const;
const LOOPBACK_HOST = '127.0.0.1';
/** Both token sets are checked with real compositing (the site follows the OS setting). */
const COLOUR_SCHEMES = ['light', 'dark'] as const;
/**
 * Worst cases visited besides the first page of each type, when built: H.R. 1 (the longest summary,
 * widest tables) and HB 1001 (all four Indiana roles) for the bill page's reflow (M2-07 W4).
 */
const WORST_CASE_PAGES = [
  'bills/us/119/hr/1/index.html',
  'bills/in/2026/hb/1001/index.html',
] as const;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
};

/** The file a request path maps to under `root`, or undefined when it escapes `root`. */
function resolveRequestPath(root: string, urlPath: string): string | undefined {
  const decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  const relativePath = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
  const candidate = normalize(join(root, relativePath));
  return candidate.startsWith(normalize(root)) ? candidate : undefined;
}

function serveDirectory(root: string): Promise<Server> {
  const server = createServer((request, response) => {
    const path = resolveRequestPath(root, request.url ?? '/');
    const candidates = path === undefined ? [] : [path, `${path}.html`, join(path, 'index.html')];
    const tryNext = async (index: number): Promise<void> => {
      const candidate = candidates[index];
      if (candidate === undefined) {
        response.writeHead(404).end();
        return;
      }
      try {
        const body = await readFile(candidate);
        response
          .writeHead(200, {
            'content-type': CONTENT_TYPES[extname(candidate)] ?? 'application/octet-stream',
          })
          .end(body);
      } catch {
        await tryNext(index + 1);
      }
    };
    void tryNext(0);
  });
  return new Promise((resolve) => server.listen(0, LOOPBACK_HOST, () => resolve(server)));
}

/** The URL path a built file is served at: 'index.html' → '/', 'a/index.html' → '/a'. */
function urlPathOf(relativePath: string): string {
  const withoutIndex = relativePath.replace(/(^|\/)index\.html$/, '');
  return `/${withoutIndex.replace(/\.html$/, '')}`;
}

async function checkPage(page: Page, url: string): Promise<readonly string[]> {
  return checkLoadedPage(page, () => page.goto(url).then(() => undefined), true);
}

/** Waits for running CSS transitions and animations, so axe never reads a colour mid-change. */
async function settleTransitions(page: Page): Promise<void> {
  await page.evaluate(
    'Promise.all(document.getAnimations().map((animation) => animation.finished)).then(() => true)',
  );
}

/**
 * The checks on whatever `load` brings up. `reloadPerCheck` false checks one load throughout (a form
 * submission is a lookup, and each costs a rate-limit token): colour scheme, viewport and reduced
 * motion are all live media changes.
 */
async function checkLoadedPage(
  page: Page,
  load: () => Promise<void>,
  reloadPerCheck: boolean,
): Promise<readonly string[]> {
  const problems: string[] = [];
  await page.setViewportSize(DESKTOP_VIEWPORT);
  if (!reloadPerCheck) {
    await load();
  }
  for (const colorScheme of COLOUR_SCHEMES) {
    await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme });
    if (reloadPerCheck) {
      await load();
    } else {
      await settleTransitions(page);
    }
    const axe = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    for (const violation of axe.violations) {
      const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
      problems.push(
        `axe ${colorScheme} ${violation.id} (${violation.impact ?? 'n/a'}): ${violation.help} at ${targets}`,
      );
    }
  }

  await page.setViewportSize(REFLOW_VIEWPORT);
  const scrollWidth = z.number().parse(await page.evaluate('document.documentElement.scrollWidth'));
  if (scrollWidth > REFLOW_VIEWPORT.width) {
    problems.push(
      `reflow: ${scrollWidth}px wide at a ${REFLOW_VIEWPORT.width}px viewport (1.4.10)`,
    );
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  if (reloadPerCheck) {
    await page.reload();
  }
  const running = z
    .number()
    .parse(
      await page.evaluate(
        "document.getAnimations().filter((animation) => animation.playState === 'running' && (animation.effect?.getTiming().duration ?? 0) > 1).length",
      ),
    );
  if (running > 0) {
    problems.push(`reduced motion: ${running} animation(s) still running`);
  }
  return problems;
}

const LOOKUP_ORIGIN_FLAG = '--lookup-origin';
const RESULTS_PATH_PATTERN = /\/lookup\/results$/;
const PENDING_TEXT = 'Looking up your districts. This usually takes a few seconds.';
const ERROR_SUMMARY_ID = 'address-error-summary';
/** How long the pending check holds the POST, so the announcement can be read before navigation. */
const PENDING_HOLD_MILLIS = 1_500;

/** One state reached by submitting the form; the address is a public-building fixture or invented. */
interface SubmittedLookupState {
  readonly label: string;
  readonly javaScriptEnabled: boolean;
  readonly address: string;
  readonly expectedText: string;
}

const SUBMITTED_LOOKUP_STATES: readonly SubmittedLookupState[] = [
  {
    label: 'resolved, no JavaScript',
    javaScriptEnabled: false,
    address: STATEHOUSE_FIXTURE.input,
    expectedText: 'Your legislators',
  },
  {
    label: 'no match, no JavaScript',
    javaScriptEnabled: false,
    address: NO_MATCH_FIXTURE.input,
    expectedText: 'Two things usually help',
  },
  // `required` blocks an empty native submit; whitespace passes it and the server answers 422.
  {
    label: 'invalid, no JavaScript',
    javaScriptEnabled: false,
    address: '   ',
    expectedText: 'There is a problem',
  },
  {
    label: 'resolved, JavaScript',
    javaScriptEnabled: true,
    address: STATEHOUSE_FIXTURE.input,
    expectedText: 'Your legislators',
  },
  {
    label: 'no match, JavaScript',
    javaScriptEnabled: true,
    address: NO_MATCH_FIXTURE.input,
    expectedText: 'Two things usually help',
  },
];

/** Waits until the form island has hydrated (Astro removes the `ssr` attribute). */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForSelector('astro-island:not([ssr])', { state: 'attached' });
}

/** Script elements removed: the page exactly as a browser without JavaScript shows it. */
const SCRIPT_ELEMENT = /<script\b[^>]*>[\s\S]*?<\/script>/gi;

/**
 * Submits the form from /lookup and returns the result page's HTML (read from the response, since a
 * context without JavaScript cannot evaluate anything in the page).
 */
async function submitLookup(
  page: Page,
  origin: string,
  state: SubmittedLookupState,
): Promise<string> {
  await page.goto(`${origin}/lookup`);
  if (state.javaScriptEnabled) {
    await waitForHydration(page);
  }
  await page.fill('#address', state.address);
  const [response] = await Promise.all([
    page.waitForResponse((candidate) =>
      RESULTS_PATH_PATTERN.test(new URL(candidate.url()).pathname),
    ),
    page.click('button[type="submit"]'),
  ]);
  await page.waitForURL(RESULTS_PATH_PATTERN);
  const html = await response.text();
  if (!html.includes(state.expectedText)) {
    throw new Error(`${state.label}: the result page does not say "${state.expectedText}"`);
  }
  return html;
}

/** With JavaScript: an empty submit stays on the page and focuses the error summary. */
async function checkEmptySubmitFocus(page: Page, origin: string): Promise<readonly string[]> {
  await page.goto(`${origin}/lookup`);
  await waitForHydration(page);
  await page.click('button[type="submit"]');
  await page.waitForSelector(`#${ERROR_SUMMARY_ID}`);
  const focused = z.string().parse(await page.evaluate('document.activeElement?.id ?? ""'));
  const invalid = await page.getAttribute('#address', 'aria-invalid');
  return [
    ...(focused === ERROR_SUMMARY_ID
      ? []
      : [`empty submit: focus is on "${focused}", not the error summary`]),
    ...(invalid === 'true' ? [] : ['empty submit: the field is not aria-invalid']),
    ...(RESULTS_PATH_PATTERN.test(page.url()) ? ['empty submit: the form was sent'] : []),
  ];
}

/** With JavaScript: a valid submit announces the pending text in the live region before the result. */
async function checkPendingAnnouncement(page: Page, origin: string): Promise<readonly string[]> {
  await page.route(RESULTS_PATH_PATTERN, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, PENDING_HOLD_MILLIS));
    await route.continue();
  });
  try {
    await page.goto(`${origin}/lookup`);
    await waitForHydration(page);
    await page.fill('#address', NO_MATCH_FIXTURE.input);
    // noWaitAfter: by default click waits for the navigation it starts, and the page is gone after.
    await page.click('button[type="submit"]', { noWaitAfter: true });
    // Vue applies the pending state on its next render; the POST is held, so there is time to see it.
    // Read with evaluate: Playwright's selector waits stall while the navigation is pending.
    const [status, disabled] = z.tuple([z.string().nullable(), z.string().nullable()]).parse(
      await page.evaluate(
        `new Promise((resolve) => requestAnimationFrame(() => resolve([
            document.querySelector('[role="status"]')?.textContent ?? null,
            document.querySelector('button[type="submit"]')?.getAttribute('aria-disabled') ?? null,
          ])))`,
      ),
    );
    await page.waitForURL(RESULTS_PATH_PATTERN);
    return [
      ...(status?.trim() === PENDING_TEXT
        ? []
        : [`valid submit: the live region says "${status?.trim() ?? ''}"`]),
      ...(disabled === 'true' ? [] : ['valid submit: the button is not aria-disabled']),
    ];
  } finally {
    await page.unroute(RESULTS_PATH_PATTERN);
  }
}

/** Every on-demand state, in its own context (JavaScript on or off). Returns the failure count. */
async function checkLookupStates(browser: Browser, origin: string): Promise<number> {
  let failures = 0;
  const report = (label: string, problems: readonly string[]): void => {
    failures += problems.length;
    console.error(`lookup ${label}: ${problems.length === 0 ? 'pass' : 'FAIL'}`);
    for (const problem of problems) {
      console.error(`  ${problem}`);
    }
  };
  for (const state of SUBMITTED_LOOKUP_STATES) {
    const context = await browser.newContext({ javaScriptEnabled: state.javaScriptEnabled });
    try {
      const page = await context.newPage();
      if (state.javaScriptEnabled) {
        report(
          state.label,
          await checkLoadedPage(
            page,
            () => submitLookup(page, origin, state).then(() => undefined),
            false,
          ),
        );
        continue;
      }
      // Without JavaScript nothing can run in the page, axe included: the result is audited in a
      // scripted page at the same origin (so /_astro/ assets load), with its scripts removed.
      const html = (await submitLookup(page, origin, state)).replace(SCRIPT_ELEMENT, '');
      const auditContext = await browser.newContext();
      try {
        const auditPage = await auditContext.newPage();
        const load = async (): Promise<void> => {
          await auditPage.goto(`${origin}/lookup`);
          await auditPage.setContent(html, { waitUntil: 'load' });
        };
        report(state.label, await checkLoadedPage(auditPage, load, false));
      } finally {
        await auditContext.close();
      }
    } finally {
      await context.close();
    }
  }
  const context = await browser.newContext({ javaScriptEnabled: true });
  try {
    const page = await context.newPage();
    report('empty submit, JavaScript', await checkEmptySubmitFocus(page, origin));
    report('pending announcement, JavaScript', await checkPendingAnnouncement(page, origin));
  } finally {
    await context.close();
  }
  return failures;
}

/** `--lookup-origin <url>` from argv, parsed as an http(s) origin; undefined when absent. */
function readLookupOrigin(argv: readonly string[]): string | undefined {
  const index = argv.indexOf(LOOKUP_ORIGIN_FLAG);
  if (index === -1) {
    return undefined;
  }
  const value = z.url({ protocol: /^https?$/ }).parse(argv[index + 1]);
  return new URL(value).origin;
}

runWebScript(async () => {
  const directory = process.argv[2];
  if (directory === undefined || directory.startsWith('--')) {
    throw new Error(`usage: a11y-browser.ts <dist/client directory> [${LOOKUP_ORIGIN_FLAG} <url>]`);
  }
  const lookupOrigin = readLookupOrigin(process.argv.slice(3));
  const site = await readBuiltSite(directory);
  const onePagePerType = new Map<PageTypeName, string>();
  for (const relativePath of listBuiltPagePaths(site)) {
    const classified = classifyBuiltPage(relativePath);
    if (classified.kind === 'classified' && !onePagePerType.has(classified.pageType)) {
      onePagePerType.set(classified.pageType, relativePath);
    }
  }
  const builtPaths = new Set(listBuiltPages(site).map((page) => page.relativePath));
  const pagesToVisit: readonly (readonly [string, string])[] = [
    ...onePagePerType,
    ...WORST_CASE_PAGES.filter(
      (path) => builtPaths.has(path) && ![...onePagePerType.values()].includes(path),
    ).map((path) => ['worst case', path] as const),
  ];
  const server = await serveDirectory(directory);
  const { port } = server.address() as AddressInfo;
  const browser = await chromium.launch();
  let failures = 0;
  try {
    // AxeBuilder opens helper pages in the page's context, so the context must be explicit.
    const context = await browser.newContext();
    const page = await context.newPage();
    for (const [pageType, relativePath] of pagesToVisit) {
      const problems = await checkPage(
        page,
        `http://${LOOPBACK_HOST}:${port}${urlPathOf(relativePath)}`,
      );
      failures += problems.length;
      console.error(`${pageType} (${relativePath}): ${problems.length === 0 ? 'pass' : 'FAIL'}`);
      for (const problem of problems) {
        console.error(`  ${problem}`);
      }
    }
    if (lookupOrigin !== undefined) {
      failures += await checkLookupStates(browser, lookupOrigin);
    }
  } finally {
    await browser.close();
    server.close();
  }
  if (failures > 0) {
    process.exitCode = 1;
  }
});
