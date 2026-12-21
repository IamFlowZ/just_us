/**
 * Facts only Dakota can supply. Each one renders as a visible "PLACEHOLDER: …" mark and fails `web-check`
 * (check-placeholders.ts) until it is replaced in methodology-copy.ts and its row deleted here.
 */
export const PLACEHOLDER_MARKER = 'PLACEHOLDER:' as const;

export const METHODOLOGY_PLACEHOLDERS = {
  operatorIdentity:
    'Who runs this site: a name or organization, one or two sentences on who you are and why you built it, and any party, campaign or employer ties a reader would expect to know',
  organisationalStatus:
    'The legal form: an individual, a company, a nonprofit, or a project with a fiscal sponsor (name it)',
  funding:
    'Who pays for the site (for example your own money, donations, a grant; name any funder), and whether money from campaigns, parties and lawmakers is refused',
  correctionsContact: 'The email address for reporting an error',
  correctionsReplyTime:
    'How soon you aim to reply to an error report (for example "within three working days")',
  repositoryUrl: 'The public URL of the code repository',
  rightsHolder:
    'The legal name that holds the copyright and the name "just us" (needed by the CLA and the trademark policy)',
  claDocument: 'A link to the contributor license agreement',
  trademarkPolicyDocument: 'A link to the trademark and fork policy',
} as const satisfies Readonly<Record<string, string>>;

export type MethodologyPlaceholderId = keyof typeof METHODOLOGY_PLACEHOLDERS;

/** The visible text of one placeholder mark: the marker, then what must replace it. */
export function placeholderText(id: MethodologyPlaceholderId): string {
  return `${PLACEHOLDER_MARKER} ${METHODOLOGY_PLACEHOLDERS[id]}`;
}
