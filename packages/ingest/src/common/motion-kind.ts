/**
 * `votes.motion_kind`: the normalized vocabulary of docs/design/schema.md, shared by every source
 * (House, Senate, Indiana). Each source maps onto a subset; the raw wording stays in `question`.
 */

/** schema.md's `votes.motion_kind` vocabulary, in the schema's order. */
export const MOTION_KINDS = [
  'passage',
  'amendment',
  'cloture',
  'concurrence',
  'conference_report',
  'nomination',
  'procedural',
  'other',
] as const;

/** One of {@link MOTION_KINDS}. */
export type MotionKind = (typeof MOTION_KINDS)[number];
