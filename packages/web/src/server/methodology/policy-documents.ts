/**
 * Every policy document the site publishes under /methodology (M2-03 fill), in the order the
 * methodology page mentions them. The route pages/methodology/[slug].astro builds one page each.
 */
import { CONTRIBUTOR_LICENSE_AGREEMENT } from './contributor-license-agreement-copy.js';
import type { PolicyDocument } from './policy-document.js';
import { TRADEMARK_POLICY } from './trademark-policy-copy.js';

export const POLICY_DOCUMENTS: readonly PolicyDocument[] = [
  CONTRIBUTOR_LICENSE_AGREEMENT,
  TRADEMARK_POLICY,
];
