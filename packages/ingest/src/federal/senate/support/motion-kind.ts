// TODO(M1-08): move to a shared votes module (the design's `votes/motion-kind.ts`) so M1-06 can
// reuse the vocabulary.

/** schema.md's votes.motion_kind vocabulary. */
export const MOTION_KINDS = [
  'passage',
  'amendment',
  'cloture',
  'concurrence',
  'nomination',
  'procedural',
  'other',
] as const;
/** One of {@link MOTION_KINDS}. */
export type MotionKind = (typeof MOTION_KINDS)[number];
