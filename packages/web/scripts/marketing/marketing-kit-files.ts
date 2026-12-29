/** Reads the real kit and repository files for the kit's tests (M2-28). Test-only. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORRECTIONS_EMAIL_ADDRESS } from '../../src/server/methodology/site-operator.js';
import {
  FIGURES_FILE_NAME,
  MARKETING_DIRECTORY,
  TEMPLATE_FILE_NAMES,
  type TemplateFileName,
} from '../render-marketing.js';
import { type CheckableText, toCheckableText } from './checkable-text.js';
import { fillDigestAnswer } from './digest-answer.js';
import { type MarketingFigures, parseMarketingFigures } from './marketing-figures.js';
import { fillTokens } from './render-template.js';

const REPOSITORY_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

export interface KitTemplate {
  readonly name: TemplateFileName;
  /** The file as committed, with the answer about the digest filled in. */
  readonly template: string;
  /** Tokens filled, marks kept. */
  readonly filled: string;
  readonly checkable: CheckableText;
}

export function readRepositoryFile(path: string): string {
  return readFileSync(join(REPOSITORY_ROOT, path), 'utf8');
}

export function collapseWhiteSpace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function readKitFigures(): MarketingFigures {
  const path = join(MARKETING_DIRECTORY, FIGURES_FILE_NAME);
  return parseMarketingFigures(readFileSync(path, 'utf8'), path);
}

/** A template as the checks see it: tokens filled, then read. */
export function toKitTemplate(name: TemplateFileName, template: string): KitTemplate {
  const filled = fillTokens(template, readKitFigures(), CORRECTIONS_EMAIL_ADDRESS);
  return { name, template, filled, checkable: toCheckableText(filled) };
}

export function readKitTemplates(isDigestSignupOpen: boolean): readonly KitTemplate[] {
  return TEMPLATE_FILE_NAMES.map((name) =>
    toKitTemplate(
      name,
      fillDigestAnswer(readFileSync(join(MARKETING_DIRECTORY, name), 'utf8'), isDigestSignupOpen),
    ),
  );
}
