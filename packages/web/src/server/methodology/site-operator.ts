/**
 * Facts about who runs the site, supplied by Dakota on 2026-12-21 (M2-03 fill). The methodology page,
 * the contributor license agreement and the trademark policy all read them from here, so the name
 * and the address are written once.
 */
import type { MethodologyHref } from './methodology-content.js';

/** The one person who runs the site; holds the copyright and the name (rightsHolder). */
export const OPERATOR_NAME = 'Dakota Lewallen' as const;

/** Where readers report an error or ask about the policies (correctionsContact). */
export const CORRECTIONS_EMAIL_ADDRESS = 'dakota.lewallen17@gmail.com' as const;

export const CORRECTIONS_EMAIL_HREF =
  `mailto:${CORRECTIONS_EMAIL_ADDRESS}` as const satisfies MethodologyHref;

/** How soon we aim to reply to an error report, as words that follow "We aim to reply" (correctionsReplyTime). */
export const CORRECTIONS_REPLY_AIM = 'within two weeks' as const;
