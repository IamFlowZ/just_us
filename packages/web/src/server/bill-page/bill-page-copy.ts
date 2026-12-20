/**
 * Every sentence the bill page writes, in one reviewed place (M2-07 §4.3, §5). Plain language,
 * neutral: the page describes where a bill stands and who wrote it, never whether that is good.
 * Source text (titles, actions, version names, summaries) is shown as written and is not here.
 */

export const BILL_PAGE_SECTION_HEADINGS = {
  status: 'Where it stands',
  summary: 'Official summary',
  sponsors: 'Sponsors',
  rollCalls: 'Floor votes',
  versions: 'Bill text',
  actions: 'History',
} as const;

export const BILL_PAGE_SECTION_IDS = {
  status: 'where-it-stands',
  summary: 'official-summary',
  sponsors: 'sponsors',
  rollCalls: 'floor-votes',
  versions: 'bill-text',
  actions: 'history',
} as const satisfies Record<keyof typeof BILL_PAGE_SECTION_HEADINGS, string>;

export const BILL_PAGE_COPY = {
  officialTitleLabel: 'Official title:',
  latestActionLabel: 'Latest action',
  noActions: 'No actions recorded yet.',

  crsLead:
    'This summary was written by the Congressional Research Service, part of the Library of Congress. We show it word for word.',
  lsaLead:
    'This digest was written by the Legislative Services Agency, which works for the Indiana General Assembly. We show it word for word.',
  noneFederal:
    'There is no official summary of this bill yet. The Congressional Research Service writes summaries of many federal bills, and a summary can take weeks or months to appear. You can read the bill itself under “Bill text” below.',
  noneIndiana:
    'There is no official digest of this bill yet. Indiana’s Legislative Services Agency usually publishes a digest when a bill is printed. You can read the bill itself under “Bill text” below.',

  sponsorLabel: 'Sponsor',
  cosponsorsLabel: 'Cosponsors',
  noCosponsors: 'No cosponsors.',
  indianaCosponsorsHeading: 'Cosponsors from Indiana',
  sponsorDetailsPending: 'Sponsor details not loaded yet.',
  noIndianaSponsors: 'No authors are listed for this bill yet.',

  rollCallsCaption: 'Recorded floor votes on this bill, newest first',
  noRollCalls: 'There have been no recorded floor votes on this bill.',
  noRollCallsIndianaNote: 'Committee votes and voice votes are not recorded here.',
  rollCallColumns: {
    date: 'Date',
    chamber: 'Chamber',
    question: 'Vote on',
    result: 'Result',
    tally: 'Count',
  },

  noVersions: 'The text of this bill has not been published yet.',
  noVersionLink: 'No public link to this version yet.',
  latestVersionNote: 'latest version',

  actionsCaption: 'Every action on this bill, newest first',
  actionColumns: { date: 'Date', chamber: 'Chamber', action: 'Action' },
  chamberNotListed: 'Not listed',
} as const;

/** 'Congressional Research Service summary of the version “Public Law” (July 4, 2025).' */
export function crsCaption(versionLabel: string, actionDateText: string | null): string {
  const when = actionDateText === null ? '' : ` (${actionDateText})`;
  return `Congressional Research Service summary of the version “${versionLabel}”${when}.`;
}

/** 'The Congressional Research Service has written 3 other summaries of earlier versions.' */
export function crsOtherSummariesSentence(count: number): string {
  return count === 1
    ? 'The Congressional Research Service has written 1 other summary of an earlier version.'
    : `The Congressional Research Service has written ${count} other summaries of earlier versions.`;
}

/** Follows crsOtherSummariesSentence: linked to the official page when there is one. */
export const CRS_OTHER_SUMMARIES_WHERE = {
  linkText: 'They are on the official page.',
  withoutLink: 'They are on congress.gov.',
} as const;

/** 'Legislative Services Agency digest of the version “Enrolled House Bill (H)”.' */
export function lsaCaption(versionName: string): string {
  return `Legislative Services Agency digest of the version “${versionName}”.`;
}

/** '37 cosponsors.' */
export function cosponsorCountSentence(count: number): string {
  return count === 1 ? '1 cosponsor.' : `${count} cosponsors.`;
}

/** 'joined July 2, 2025' */
export function joinedNote(dateText: string): string {
  return `joined ${dateText}`;
}

/** 'withdrew on July 22, 2026' */
export function withdrewNote(dateText: string): string {
  return `withdrew on ${dateText}`;
}

/** 'Read “Enrolled Bill” (web page)' | 'Read “Enrolled Bill” (PDF)' */
export function versionLinkLabel(
  versionName: string,
  mediaType: 'text/html' | 'application/pdf',
): string {
  return `Read “${versionName}” (${mediaType === 'text/html' ? 'web page' : 'PDF'})`;
}

/** 'Official page on congress.gov' */
export function officialPageLabel(host: string): string {
  return `Official page on ${host}`;
}

/** 'A House bill in the 119th Congress, introduced May 20, 2025.' */
export function contextLine(
  typeName: string,
  sessionPhrase: string,
  introducedText: string | null,
): string {
  const article = /^[aeiou]/i.test(typeName) ? 'An' : 'A';
  const introduced = introducedText === null ? '' : `, introduced ${introducedText}`;
  return `${article} ${typeName} in ${sessionPhrase}${introduced}.`;
}

/** Federal: 'the 119th Congress'; Indiana: 'the Indiana General Assembly’s 2026 Regular Session'. */
export function sessionPhrase(isFederal: boolean, sessionName: string): string {
  return isFederal ? `the ${sessionName}` : `the Indiana General Assembly’s ${sessionName}`;
}

/** 'H.R. 1, 119th Congress' | 'HB 1001, Indiana 2026 Regular Session' (the layout adds ' | just us'). */
export function documentTitle(identifier: string, isFederal: boolean, sessionName: string): string {
  return isFederal ? `${identifier}, ${sessionName}` : `${identifier}, Indiana ${sessionName}`;
}

/** '76 yes, 15 no, 9 did not vote': present and not voting only when non-zero. */
export function tallyText(counts: {
  readonly yesCount: number;
  readonly noCount: number;
  readonly presentCount: number;
  readonly notVotingCount: number;
}): string {
  const parts = [`${counts.yesCount} yes`, `${counts.noCount} no`];
  if (counts.presentCount > 0) {
    parts.push(`${counts.presentCount} present`);
  }
  if (counts.notVotingCount > 0) {
    parts.push(`${counts.notVotingCount} did not vote`);
  }
  return parts.join(', ');
}

/** Indiana results from `passed`. */
export const INDIANA_RESULT_TEXT = { passed: 'Passed', failed: 'Failed' } as const;
