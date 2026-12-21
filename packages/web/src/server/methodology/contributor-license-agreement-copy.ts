/**
 * The just_us Contributor License Agreement (individual), as data (M2-03 fill, 2026-12-21). It follows
 * the structure of the Apache Individual CLA, shorter and in plain language: definitions, the
 * contributor keeps copyright, a copyright license with the right to relicense (research Part 1: a
 * CLA keeps a later move to a nonprofit or another license possible), a matching patent license,
 * representations, no support and "as is", and how to agree.
 *
 * The canonical text is CLA.md at the repository root; policy-documents-markdown.test.ts fails if
 * the two drift. Edit both together.
 */
import { CONTRIBUTOR_LICENSE_AGREEMENT_PATH } from '../site-routes.js';
import { code, link, list, paragraph } from './methodology-content.js';
import type { PolicyDocument } from './policy-document.js';
import {
  CORRECTIONS_EMAIL_ADDRESS,
  CORRECTIONS_EMAIL_HREF,
  OPERATOR_NAME,
} from './site-operator.js';

/** The line a contributor adds to their first pull request to agree. */
export const CLA_AGREEMENT_LINE = 'I agree to the just_us Contributor License Agreement.';

export const CONTRIBUTOR_LICENSE_AGREEMENT: PolicyDocument = {
  slug: 'contributor-license-agreement',
  path: CONTRIBUTOR_LICENSE_AGREEMENT_PATH,
  title: 'Contributor License Agreement',
  description: `The terms for contributing to just_us: you keep your copyright and give ${OPERATOR_NAME} a license to use your work.`,
  intro: [
    paragraph('Version 1, December 21, 2026.'),
    paragraph(
      'This agreement is for anyone who contributes to just_us as an individual. It follows the structure of the Apache Individual Contributor License Agreement, made shorter.',
    ),
  ],
  sections: [
    {
      id: 'words-used-here',
      heading: 'Words used here',
      blocks: [
        list(
          ['"You" means the person who agrees to this agreement and sends a Contribution.'],
          [
            '"Contribution" means any code, text, or other work you send to the project to include. This covers pull requests, patches, and suggested changes.',
          ],
          ['"The project" means just_us: the software that runs this site, and its documents.'],
          [
            `"${OPERATOR_NAME}" means ${OPERATOR_NAME}, and any person or organization ${OPERATOR_NAME} transfers the project to.`,
          ],
        ),
      ],
    },
    {
      id: 'you-keep-your-copyright',
      heading: 'You keep your copyright',
      blocks: [
        paragraph(
          `You keep the copyright in your Contribution. This agreement does not transfer it. It gives ${OPERATOR_NAME} a license, described below.`,
        ),
      ],
    },
    {
      id: 'copyright-license',
      heading: 'Copyright license',
      blocks: [
        paragraph(
          `You give ${OPERATOR_NAME} a copyright license to your Contribution. The license is:`,
        ),
        list(
          ['perpetual: it does not end;'],
          ['worldwide: it applies in every country;'],
          ['non-exclusive: you may still use your Contribution in any way you like;'],
          ['royalty-free: no one pays you for it;'],
          ['irrevocable: you cannot take it back.'],
        ),
        paragraph(`Under this license, ${OPERATOR_NAME} may:`),
        list(
          ['use, reproduce, and modify your Contribution;'],
          ['distribute it, alone or as part of the project;'],
          [
            "sublicense it, and license it under any terms, including the project's current license or a different one.",
          ],
        ),
        paragraph(
          'To sublicense means to let others use your Contribution under these rights. The last point lets the project change its license later. For example, the project might move to a nonprofit or to another open source license.',
        ),
      ],
    },
    {
      id: 'patent-license',
      heading: 'Patent license',
      blocks: [
        paragraph(
          'This section applies if you hold or can license a patent that your Contribution uses.',
        ),
        paragraph(
          `You give ${OPERATOR_NAME}, and everyone who receives the project, a patent license on the same terms as the copyright license. It is perpetual, worldwide, non-exclusive, royalty-free, and irrevocable.`,
        ),
        paragraph(
          'It lets them make, use, sell, offer to sell, import, and distribute your Contribution, alone or as part of the project.',
        ),
        paragraph(
          'It covers only patent claims that you can license and that your Contribution necessarily infringes, alone or combined with the project.',
        ),
      ],
    },
    {
      id: 'what-you-promise',
      heading: 'What you promise',
      blocks: [
        paragraph('By agreeing, you promise that:'),
        list(
          ['your Contribution is your original work, or you have the right to submit it;'],
          [
            'you are legally entitled to give the licenses in this agreement, and no employer or other person has a claim that stops you;',
          ],
          [
            'you identify any part of your Contribution that is not your own work, with where it came from and its license.',
          ],
        ),
      ],
    },
    {
      id: 'no-support-and-as-is',
      heading: 'No support, and "as is"',
      blocks: [
        paragraph(
          'You do not have to support your Contribution, fix it, or answer questions about it.',
        ),
        paragraph(
          'You provide your Contribution "as is", without warranties or conditions of any kind. You may offer support or a warranty on your own terms.',
        ),
      ],
    },
    {
      id: 'how-to-agree',
      heading: 'How to agree',
      blocks: [
        paragraph('Add this line to the description of your first pull request:'),
        paragraph(code(CLA_AGREEMENT_LINE)),
        paragraph(
          'Also add a sign-off line to each commit. Running ',
          code('git commit -s'),
          ' adds it for you. It looks like this:',
        ),
        paragraph(code('Signed-off-by: Your Name <you@example.com>')),
        paragraph('The agreement then covers each Contribution you send to the project.'),
        paragraph(
          'Questions? Email ',
          link(CORRECTIONS_EMAIL_ADDRESS, CORRECTIONS_EMAIL_HREF),
          '.',
        ),
      ],
    },
  ],
};
