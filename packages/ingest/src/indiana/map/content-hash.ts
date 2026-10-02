/**
 * `votes.content_sha256`: a hash of what a vote says, identical for the API and the bulk record
 * of the same vote, so change detection works across adapters (design §3.8).
 */
import { sha256HexOfText } from '../../common/content-hash.js';
import type { OpenStatesVoteRecord } from '../records/bill-record.js';
import { voteStartKey } from './roll-call.js';

/** Bump when the canonical form changes (every stored hash then reads as changed once). */
export const VOTE_CONTENT_HASH_VERSION = 1;

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

/**
 * sha256 hex of canonical JSON { version, billSourceId, chamber, startInstant, motionText, result,
 * counts sorted by option, positions sorted by (voterPersonId ?? '', voterName, option) }.
 */
export function computeVoteContentSha256(vote: OpenStatesVoteRecord, billSourceId: string): string {
  const counts = [...vote.counts]
    .map((count) => ({ option: count.option, value: count.value }))
    .sort((left, right) => compareCodeUnits(left.option, right.option) || left.value - right.value);
  const positions = [...vote.positions]
    .map((position) => ({
      voterPersonId: position.voterPersonId ?? '',
      voterName: position.voterName,
      option: position.option,
    }))
    .sort(
      (left, right) =>
        compareCodeUnits(left.voterPersonId, right.voterPersonId) ||
        compareCodeUnits(left.voterName, right.voterName) ||
        compareCodeUnits(left.option, right.option),
    );
  const canonical = JSON.stringify({
    version: VOTE_CONTENT_HASH_VERSION,
    billSourceId,
    chamber: vote.organizationClassification,
    startInstant: voteStartKey(vote.startDate),
    motionText: vote.motionText,
    result: vote.result,
    counts,
    positions,
  });
  // sha256 of the UTF-8 bytes: byte-identical to node:crypto's update(string) before M1-08.
  return sha256HexOfText(canonical);
}
