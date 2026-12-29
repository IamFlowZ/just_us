/**
 * `just marketing` (M2-28): renders the copy kit in docs/marketing. By default it writes review copy,
 * with every source under the text, to dist/review. With --publish it writes paste-ready text to
 * dist/publish, and refuses while the figures are not today's production reading, a source awaits
 * another card, the press quote is unfilled, the answer about the email digest (DIGEST_SIGNUP_OPEN) is not what the
 * site offered at the reading, or the text has a banned word or a forbidden claim. A
 * refused publish also removes the last published output, so stale copy cannot be posted. All six files are written, or none. No network, no database.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { todayInIndiana } from '../src/server/build-date.js';
import { DIGEST_SIGNUP_VARIABLE, resolveDigestSignup } from '../src/server/digest-signup-switch.js';
import { MarketingKitInvalidError } from '../src/server/errors.js';
import { CORRECTIONS_EMAIL_ADDRESS } from '../src/server/methodology/site-operator.js';
import { toCheckableText } from './marketing/checkable-text.js';
import { fillDigestAnswer } from './marketing/digest-answer.js';
import { type MarketingFigures, parseMarketingFigures } from './marketing/marketing-figures.js';
import {
  describeTemplateProblem,
  fillTokens,
  RENDER_MODES,
  type RenderMode,
  renderTemplate,
} from './marketing/render-template.js';
import { findWordingProblems } from './marketing/wording-problems.js';
import { runWebScript } from './run-web-script.js';

export const MARKETING_DIRECTORY = fileURLToPath(
  new URL('../../../docs/marketing', import.meta.url),
);
export const FIGURES_FILE_NAME = 'figures.json';
export const TEMPLATE_FILE_NAMES = [
  'launch-announcement.md',
  'one-pager.md',
  'social-posts.md',
  'press-release.md',
  'outreach-email.md',
  'faq.md',
] as const;
export type TemplateFileName = (typeof TEMPLATE_FILE_NAMES)[number];
/** The one template that may quote a person. */
export const QUOTING_TEMPLATE_FILE_NAME = 'press-release.md' satisfies TemplateFileName;

const PUBLISH_FLAG = '--publish';
const USAGE = 'usage: just marketing [--publish]';

/** review without arguments, publish with --publish; anything else throws with the usage line. Pure. */
export function parseRenderMode(commandArguments: readonly string[]): RenderMode {
  const unknown = commandArguments.filter((argument) => argument !== PUBLISH_FLAG);
  if (unknown.length > 0) {
    throw new MarketingKitInvalidError([`unknown argument ${unknown.join(' ')}; ${USAGE}`]);
  }
  return commandArguments.length > 0 ? RENDER_MODES.publish : RENDER_MODES.review;
}

export interface MarketingFile {
  readonly name: TemplateFileName;
  readonly text: string;
}

/** Renders every template, or throws one MarketingKitInvalidError listing every file's problems. Pure. */
export function renderMarketingFiles(
  templates: readonly MarketingFile[],
  figures: MarketingFigures,
  mode: RenderMode,
  today: string,
): readonly MarketingFile[] {
  const contact = CORRECTIONS_EMAIL_ADDRESS;
  const outcomes = templates.map(({ name, text: template }) => {
    const rendered = renderTemplate({
      template,
      figures,
      contact,
      mode,
      today,
      allowsQuotes: name === QUOTING_TEMPLATE_FILE_NAME,
    });
    if (!rendered.ok) {
      return { problems: rendered.error.map((p) => `${name}: ${describeTemplateProblem(p)}`) };
    }
    try {
      // The same reader the tests use, so unsupported Markdown never reaches the output.
      const checkable = toCheckableText(fillTokens(template, figures, contact));
      const wording = mode === RENDER_MODES.publish ? findWordingProblems(checkable) : [];
      if (wording.length > 0) {
        return { problems: wording.map((problem) => `${name}: ${problem}`) };
      }
    } catch (error) {
      if (error instanceof MarketingKitInvalidError) {
        return { problems: error.problems.map((problem) => `${name}: ${problem}`) };
      }
      throw error;
    }
    return { problems: [], file: { name, text: rendered.value } };
  });
  const problems = outcomes.flatMap((outcome) => outcome.problems);
  if (problems.length > 0) {
    throw new MarketingKitInvalidError(problems);
  }
  return outcomes.flatMap(({ file }) => (file === undefined ? [] : [file]));
}

async function readKitFile(directory: string, name: string): Promise<string> {
  const path = join(directory, name);
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    throw new MarketingKitInvalidError([`cannot read ${path}`], error);
  }
}

/** Reads the kit in `directory`, renders it and writes `dist/<mode>`. Returns the output directory. */
export async function renderMarketingKit(
  directory: string,
  mode: RenderMode,
  now: Date,
  isDigestSignupOpen = false,
): Promise<string> {
  const outputDirectory = join(directory, 'dist', mode);
  if (mode === RENDER_MODES.publish) {
    await rm(outputDirectory, { recursive: true, force: true });
  }
  const figures = parseMarketingFigures(
    await readKitFile(directory, FIGURES_FILE_NAME),
    join(directory, FIGURES_FILE_NAME),
  );
  const templates = await Promise.all(
    TEMPLATE_FILE_NAMES.map(async (name) => ({
      name,
      text: fillDigestAnswer(await readKitFile(directory, name), isDigestSignupOpen),
    })),
  );
  const files = renderMarketingFiles(templates, figures, mode, todayInIndiana(now));
  await mkdir(outputDirectory, { recursive: true });
  await Promise.all(files.map(({ name, text }) => writeFile(join(outputDirectory, name), text)));
  return outputDirectory;
}

const isDirectRun = process.argv[1]?.endsWith('render-marketing.ts') === true;
if (isDirectRun) {
  runWebScript(async () => {
    const mode = parseRenderMode(process.argv.slice(2));
    const signup = resolveDigestSignup(process.env[DIGEST_SIGNUP_VARIABLE]);
    if (signup.kind === 'invalid') {
      throw new MarketingKitInvalidError([signup.problem]);
    }
    const outputDirectory = await renderMarketingKit(
      MARKETING_DIRECTORY,
      mode,
      new Date(),
      signup.isOpen,
    );
    console.error(`marketing: wrote ${TEMPLATE_FILE_NAMES.length} file(s) to ${outputDirectory}`);
  });
}
