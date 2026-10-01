import { describe, expect, it } from 'vitest';
import { classifySenateMotionKind, classifySenateVoteOutcome } from './vote-classification.js';

describe('classifySenateMotionKind', () => {
  it.each([
    // The 13 question values of 119-2 (research Q1) …
    ['On the Cloture Motion', 'cloture'],
    ['On the Nomination', 'nomination'],
    ['On the Motion', 'procedural'],
    ['On the Motion to Proceed', 'procedural'],
    ['On Cloture on the Motion to Proceed', 'cloture'],
    ['On the Motion to Discharge', 'procedural'],
    ['On the Amendment', 'amendment'],
    ['On the Motion to Table', 'procedural'],
    ['On Passage of the Bill', 'passage'],
    ['On the Concurrent Resolution', 'passage'],
    ['On the Resolution', 'passage'],
    ['On the Point of Order', 'procedural'],
    ['On the Joint Resolution', 'passage'],
    // … flattened mixed content and historical values.
    ['On the Amendment S.Amdt. 6776', 'amendment'],
    ['On Overriding the Veto', 'passage'],
    ['On the Conference Report', 'passage'],
    ['On the Resolution of Ratification', 'passage'],
    ['On the Motion to Concur in the House Amendment to the Senate Amendment', 'concurrence'],
    ['On the Decision of the Chair', 'procedural'],
    ['On Concurring in the House Amendment', 'concurrence'],
    ['Guilty or Not Guilty', 'other'],
    ['', 'other'],
  ] as const)('%s → %s', (question, kind) => {
    expect(classifySenateMotionKind(question)).toBe(kind);
  });
});

describe('classifySenateVoteOutcome', () => {
  it.each([
    ['Cloture Motion Agreed to', true],
    ['Cloture on the Motion to Proceed Agreed to', true],
    ['Cloture on the Motion to Proceed Rejected', false],
    ['Cloture Motion Rejected', false],
    ['Nomination Confirmed', true],
    ['Amendment Agreed to', true],
    ['Amendment Rejected', false],
    ['Bill Passed', true],
    ['Joint Resolution Passed', true],
    ['Resolution Agreed to', true],
    ['Concurrent Resolution Agreed to', true],
    ['Concurrent Resolution Rejected', false],
    ['Motion Agreed to', true],
    ['Motion Rejected', false],
    ['Motion to Proceed Agreed to', true],
    ['Motion to Proceed Rejected', false],
    ['Motion to Table Agreed to', true],
    ['Motion to Discharge Rejected', false],
    ['Point of Order Well Taken', true],
    ['Point of Order Not Well Taken', false],
    ['Veto Overridden', true],
    ['Veto Sustained', false],
    ['Decision of the Chair Sustained', true],
    ['Decision of the Chair Not Sustained', false],
    ['Guilty', true],
    ['Not Guilty', false],
    ['Bill Defeated', false],
    ['Motion Failed', false],
    ['nomination confirmed', true],
  ] as const)('%s → %s', (voteResult, passed) => {
    expect(classifySenateVoteOutcome(voteResult)).toBe(passed);
  });

  it('returns null for an unknown phrase', () => {
    expect(classifySenateVoteOutcome('Motion Withdrawn')).toBeNull();
    expect(classifySenateVoteOutcome('')).toBeNull();
  });
});
