/**
 * The just_us trademark and fork policy, as data (M2-03 fill, 2026-12-21). A license cannot make a
 * fork keep the privacy or neutrality rules (research Part 1, "What a licence cannot do"); the name
 * can. Anyone may fork the code under the AGPL; a fork may use the name only if it keeps those rules.
 *
 * The canonical text is TRADEMARK-POLICY.md at the repository root; policy-documents-markdown.test.ts
 * fails if the two drift. Edit both together.
 */
import { TRADEMARK_POLICY_PATH } from '../site-routes.js';
import { link, list, paragraph } from './methodology-content.js';
import { AGPL_URL } from './methodology-copy.js';
import type { PolicyDocument } from './policy-document.js';
import {
  CORRECTIONS_EMAIL_ADDRESS,
  CORRECTIONS_EMAIL_HREF,
  OPERATOR_NAME,
} from './site-operator.js';

export const TRADEMARK_POLICY: PolicyDocument = {
  slug: 'trademark-policy',
  path: TRADEMARK_POLICY_PATH,
  title: 'Trademark and fork policy',
  description:
    'What a copy of just_us may call itself, and the privacy and neutrality rules a copy keeps to use the name.',
  intro: [
    paragraph('Version 1, December 21, 2026.'),
    paragraph(
      'The code of just_us is open source. This policy covers its name, which is separate from the code.',
    ),
  ],
  sections: [
    {
      id: 'who-owns-the-name',
      heading: 'Who owns the name',
      blocks: [
        paragraph(
          `The names "just_us" and "just us", and any logo for the site, belong to ${OPERATOR_NAME}.`,
        ),
        paragraph(
          'They are not registered. They are common-law trademarks, which come from using a name in public.',
        ),
      ],
    },
    {
      id: 'anyone-may-fork-the-code',
      heading: 'Anyone may fork the code',
      blocks: [
        paragraph(
          'The code is licensed under the ',
          link('GNU Affero General Public License, version 3', AGPL_URL),
          '. Anyone may copy it, change it, and run their own copy. This policy does not limit those rights. It covers only the name.',
        ),
      ],
    },
    {
      id: 'when-a-copy-may-use-the-name',
      heading: 'When a copy may use the name',
      blocks: [
        paragraph(
          'A copy may call itself just_us, or say it is "based on just_us", only if it keeps two rules.',
        ),
        paragraph(
          'This covers branding a copy with the name, not a plain statement of where its code came from, which is always allowed.',
        ),
        paragraph('First, the privacy rules:'),
        list(
          ['From an address, it stores only the resolved districts.'],
          ['It never stores addresses, coordinates, ZIP codes, or IP addresses.'],
          ["It sends an address to one place only: the U.S. Census Bureau's Geocoder."],
          ['It uses no third-party scripts or trackers.'],
        ),
        paragraph('Second, the neutrality rule:'),
        list(
          ['Every bill summary it shows is official text, word for word.'],
          [
            'It shows no summaries written by software, and no editorial text that judges a bill or a lawmaker.',
          ],
        ),
      ],
    },
    {
      id: 'otherwise-use-a-different-name',
      heading: 'Otherwise, use a different name',
      blocks: [
        paragraph(
          'A copy that does not keep these rules has to use a different name. It may not call itself "just_us" or "just us".',
        ),
        paragraph(`It also may not suggest that just_us or ${OPERATOR_NAME} endorses it.`),
      ],
    },
    {
      id: 'attribution-is-always-allowed',
      heading: 'Attribution is always allowed',
      blocks: [
        paragraph(
          'Any copy may say plainly where its code came from, for example "derived from code by just_us". The AGPL allows this, and this policy does not limit it.',
        ),
      ],
    },
    {
      id: 'asking-about-an-exception',
      heading: 'Asking about an exception',
      blocks: [
        paragraph(
          'To ask about an exception, or about anything in this policy, email ',
          link(CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF),
          '.',
        ),
      ],
    },
  ],
};
