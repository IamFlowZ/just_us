/** The API adapter (design §3.4): a parsed Open States bill → the adapter-neutral record. Pure. */
import type { OpenStatesBillDto, OpenStatesVoteEventDto } from '../client/dtos.js';
import type {
  OpenStatesBillRecord,
  OpenStatesLinkRecord,
  OpenStatesVoteRecord,
} from './bill-record.js';

const API_ADAPTER = 'openstates-api-v3' as const;

function toLinkRecords(
  links: readonly { readonly url: string; readonly note?: string | null | undefined }[],
): readonly OpenStatesLinkRecord[] {
  return links.map((link) => ({ url: link.url, note: link.note ?? '' }));
}

/** One API vote event → the neutral vote record; `raw` keeps the whole event. */
export function toVoteRecordFromApi(vote: OpenStatesVoteEventDto): OpenStatesVoteRecord {
  return {
    openstatesVoteId: vote.id,
    motionText: vote.motion_text,
    motionClassification: vote.motion_classification ?? [],
    startDate: vote.start_date,
    result: vote.result,
    organizationClassification: vote.organization.classification,
    counts: vote.counts.map((count) => ({ option: count.option, value: count.value })),
    positions: vote.votes.map((position) => ({
      option: position.option,
      voterName: position.voter_name,
      voterPersonId: position.voter?.id ?? null,
    })),
    sources: toLinkRecords(vote.sources),
    raw: { adapter: API_ADAPTER, payload: vote },
  };
}

/**
 * One API bill → the neutral record. `fetchedAt` is the page's fetch time; `raw.payload` is the
 * bill without `votes` (each vote's `raw` holds the vote itself).
 */
export function toBillRecordFromApi(
  bill: OpenStatesBillDto,
  fetchedAt: string,
): OpenStatesBillRecord {
  const { votes, ...billWithoutVotes } = bill;
  return {
    openstatesBillId: bill.id,
    sessionIdentifier: bill.session,
    identifier: bill.identifier,
    title: bill.title,
    classification: bill.classification,
    subjects: bill.subject,
    originOrganizationClassification: bill.from_organization.classification,
    updatedAt: bill.updated_at,
    openstatesUrl: bill.openstates_url,
    sources: toLinkRecords(bill.sources),
    sponsorships: bill.sponsorships.map((sponsorship) => ({
      name: sponsorship.name,
      classification: sponsorship.classification,
      primary: sponsorship.primary,
      entityType: sponsorship.entity_type,
      personId: sponsorship.person?.id ?? null,
    })),
    actions: bill.actions.map((action) => ({
      order: action.order,
      date: action.date,
      description: action.description,
      classification: action.classification,
      organizationClassification: action.organization.classification,
      raw: action,
    })),
    versions: bill.versions.map((version) => ({
      note: version.note,
      date: version.date,
      links: version.links.map((link) => ({ url: link.url, mediaType: link.media_type })),
    })),
    abstracts: bill.abstracts.map((abstract) => ({
      abstract: abstract.abstract,
      note: abstract.note ?? '',
    })),
    votes: votes.map(toVoteRecordFromApi),
    fetchedAt,
    raw: { adapter: API_ADAPTER, payload: billWithoutVotes },
  };
}
