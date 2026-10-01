/**
 * Independent acceptance tests for `classifySenateMotionKind` / `classifySenateVoteOutcome`.
 * The design (docs/design/M1-05-senate-votes.md §3.5) originally specified the concurrence rule as
 * `/\bConcur/`, but the implementation log records a deviation: that pattern also matches "On the
 * Concurrent Resolution" (vote 244), which the design's own field-mapping table says must classify
 * as 'passage'. This file re-derives the expectation from the design's table and the research
 * inventory (docs/research/senate-gov-votes-and-crosswalk.md Q1/Q2), independent of
 * vote-classification.test.ts, and locks in the corrected behavior as an acceptance check.
 */
import { describe, expect, it } from 'vitest';
import { classifySenateMotionKind, classifySenateVoteOutcome } from './vote-classification.js';

describe('classifySenateMotionKind: the concurrence-vs-passage regression', () => {
  it("'On the Concurrent Resolution' (vote 244) is 'passage', not 'concurrence'", () => {
    // Design §3.6's field-mapping table is explicit: vote 244's motion_kind is 'passage'. The
    // literal string "Concurrent" contains "Concur", so a naive /\bConcur/ pattern misclassifies
    // every concurrent-resolution vote as 'concurrence'.
    expect(classifySenateMotionKind('On the Concurrent Resolution')).toBe('passage');
  });

  it("a real concurrence motion ('On the Motion to Concur…') still classifies as 'concurrence'", () => {
    expect(
      classifySenateMotionKind('On the Motion to Concur in the House Amendment to S. 1234'),
    ).toBe('concurrence');
    expect(classifySenateMotionKind('On Concurring in the House Amendment')).toBe('concurrence');
  });

  it('other passage-family questions are unaffected by the fix', () => {
    expect(classifySenateMotionKind('On Passage of the Bill')).toBe('passage');
    expect(classifySenateMotionKind('On the Joint Resolution')).toBe('passage');
    expect(classifySenateMotionKind('On the Resolution')).toBe('passage');
    expect(classifySenateMotionKind('On the Conference Report')).toBe('passage');
    expect(classifySenateMotionKind('On Overriding the Veto')).toBe('passage');
  });
});

describe('classifySenateMotionKind: the research inventory of 119-2 questions', () => {
  it.each([
    ['On the Cloture Motion', 'cloture'],
    ['On Cloture on the Motion to Proceed', 'cloture'],
    ['On the Nomination', 'nomination'],
    ['On the Nomination PN999-1', 'nomination'],
    ['On the Amendment', 'amendment'],
    ['On the Amendment S.Amdt. 6776', 'amendment'],
    ['On the Motion', 'procedural'],
    ['On the Motion to Proceed', 'procedural'],
    ['On the Motion to Discharge', 'procedural'],
    ['On the Motion to Table', 'procedural'],
    ['On the Point of Order', 'procedural'],
    ['On the Decision of the Chair', 'procedural'],
    // Not in the SENATE_MOTION_KIND_RULES table at all: an impeachment trial question.
    ['Guilty or Not Guilty', 'other'],
  ] as const)('%s -> %s', (question, expected) => {
    expect(classifySenateMotionKind(question)).toBe(expected);
  });
});

describe('classifySenateVoteOutcome: the research inventory of vote_result phrases', () => {
  it.each([
    ['Cloture Motion Agreed to', true],
    ['Cloture Motion Rejected', false], // vote 00073: 53-47 fails a 3/5 threshold, tallies unused
    ['Nomination Confirmed', true],
    ['Amendment Agreed to', true],
    ['Amendment Rejected', false],
    ['Bill Passed', true],
    ['Joint Resolution Passed', true],
    ['Resolution Agreed to', true],
    ['Concurrent Resolution Agreed to', true],
    ['Concurrent Resolution Rejected', false], // vote 244
    ['Motion Agreed to', true],
    ['Motion Rejected', false],
    ['Motion to Proceed Agreed to', true],
    ['Motion to Table Agreed to', true],
    ['Motion to Discharge Rejected', false],
    ['Point of Order Well Taken', true], // vote 00009: contains "Well Taken", not merely a suffix match trap
    ['Point of Order Not Well Taken', false], // must be checked before the pass list ("Well Taken" substring)
    ['Veto Overridden', true], // vote 116-2-00292
    ['Veto Sustained', false], // shares "Sustained" with the pass list; must resolve to false
    ['Not Guilty', false], // vote 116-2-00033; shares "Guilty" with the pass list
    ['Guilty', true],
    ['Decision of the Chair Sustained', true],
  ] as const)('%s -> %s', (voteResult, expected) => {
    expect(classifySenateVoteOutcome(voteResult)).toBe(expected);
  });

  it('an unrecognized phrase yields null, not a guess or a thrown error', () => {
    expect(classifySenateVoteOutcome('Something Senate.gov Never Printed Before')).toBeNull();
  });

  it('is case-insensitive and tolerant of surrounding whitespace', () => {
    expect(classifySenateVoteOutcome('  bill passed  ')).toBe(true);
    expect(classifySenateVoteOutcome('BILL REJECTED')).toBe(false);
  });
});
