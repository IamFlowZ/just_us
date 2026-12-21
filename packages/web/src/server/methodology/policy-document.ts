/**
 * A policy document published under the methodology page (M2-03 fill, 2026-12-21): the contributor
 * license agreement and the trademark policy. The canonical text is Markdown at the repository root
 * (CLA.md, TRADEMARK-POLICY.md); the site renders the same text from this data, and
 * policy-documents-markdown.test.ts proves the two carry the same paragraphs. Pure.
 */
import type { CONTRIBUTOR_LICENSE_AGREEMENT_PATH, TRADEMARK_POLICY_PATH } from '../site-routes.js';
import {
  blocksToPlainLines,
  type ContentBlock,
  type ContentSection,
} from './methodology-content.js';

export type PolicyDocumentPath =
  | typeof CONTRIBUTOR_LICENSE_AGREEMENT_PATH
  | typeof TRADEMARK_POLICY_PATH;

export interface PolicyDocument {
  /** The route's last path segment: `/methodology/<slug>`. */
  readonly slug: string;
  readonly path: PolicyDocumentPath;
  /** The visible h1 and the document title ("<title> | just us"). */
  readonly title: string;
  /** The meta description; not part of the document's text. */
  readonly description: string;
  /** Blocks between the h1 and the first section (version line, purpose). */
  readonly intro: readonly ContentBlock[];
  readonly sections: readonly ContentSection[];
}

/** The text a reader sees, in order: the title, the intro, then each heading and its blocks. Pure. */
export function policyDocumentPlainLines(document: PolicyDocument): readonly string[] {
  return [
    document.title,
    ...blocksToPlainLines(document.intro),
    ...document.sections.flatMap((section) => [
      section.heading,
      ...blocksToPlainLines(section.blocks),
    ]),
  ];
}
