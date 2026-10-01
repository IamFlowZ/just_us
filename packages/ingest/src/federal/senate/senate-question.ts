import { xmlTextContent } from '@just-us/shared';
import type { SenateQuestionNode } from './roll-call-vote-schema.js';

const WHITESPACE_RUN = /\s+/g;

/** Collapses whitespace runs to one space and trims. */
export function collapseWhitespace(text: string): string {
  return text.replace(WHITESPACE_RUN, ' ').trim();
}

/**
 * string → itself; { '#text': 'On the Amendment', measure: 'S.Amdt. 6776' } →
 * 'On the Amendment S.Amdt. 6776'. The element's own text comes first, then its children, joined
 * by one space, whitespace collapsed. The parser loses the order of text and element, but
 * senate.gov always puts <measure> last (53 of 53 in 119-2).
 */
export function flattenSenateQuestion(node: SenateQuestionNode): string {
  return collapseWhitespace(xmlTextContent(node));
}
