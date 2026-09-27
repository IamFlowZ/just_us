import { describe, expect, it } from 'vitest';
import { type Card, CardParseError, parseCard, renderBoard } from './board.js';

const sampleCard = `---
id: M1-04
title: Congress.gov client
milestone: M1
status: design
depends_on: [M1-02, M1-03]
branch: null
approvals:
  design: null
  final: null
created: 2026-09-26
updated: 2026-09-26
---
## Goal
Something.
`;

function card(overrides: Partial<Card>): Card {
  return {
    id: 'M1-00',
    title: 'x',
    milestone: 'M1',
    status: 'backlog',
    dependsOn: [],
    branch: null,
    designApproved: false,
    finalApproved: false,
    updated: '2026-09-26',
    file: 'kanban/cards/x.md',
    ...overrides,
  };
}

describe('parseCard', () => {
  it('reads frontmatter into a typed card', () => {
    const parsed = parseCard(sampleCard, 'kanban/cards/M1-04.md');
    expect(parsed).toMatchObject({
      id: 'M1-04',
      title: 'Congress.gov client',
      status: 'design',
      dependsOn: ['M1-02', 'M1-03'],
      designApproved: false,
    });
  });

  it('rejects an unknown status', () => {
    const broken = sampleCard.replace('status: design', 'status: doing');
    expect(() => parseCard(broken, 'x.md')).toThrowError(CardParseError);
  });

  it('rejects a card without frontmatter', () => {
    expect(() => parseCard('## Goal only', 'x.md')).toThrowError(/missing YAML frontmatter/);
  });

  it('records approvals when present', () => {
    const approved = sampleCard.replace(
      'design: null',
      'design: { by: Dakota, date: 2026-09-26, note: ok }',
    );
    expect(parseCard(approved, 'x.md').designApproved).toBe(true);
  });
});

describe('renderBoard', () => {
  it('groups cards by status in pipeline order and flags unmet dependencies', () => {
    const output = renderBoard([
      card({ id: 'M1-02', title: 'Schema', status: 'implementation', branch: 'card/M1-02' }),
      card({ id: 'M1-01', title: 'Scaffold', status: 'done' }),
      card({ id: 'M1-04', title: 'Congress', status: 'design', dependsOn: ['M1-01', 'M1-02'] }),
    ]);
    const lines = output.split('\n');
    expect(lines[0]).toBe('DESIGN (1)');
    expect(lines[1]).toBe('  M1-04  Congress  waits on M1-02');
    expect(output).toContain('IMPLEMENTATION (1)');
    expect(output).toContain('  M1-02  Schema  [card/M1-02]');
    expect(output.indexOf('DESIGN')).toBeLessThan(output.indexOf('IMPLEMENTATION'));
    expect(output.indexOf('IMPLEMENTATION')).toBeLessThan(output.indexOf('DONE'));
  });

  it('marks human gates', () => {
    const output = renderBoard([card({ id: 'M1-03', status: 'design-approval' })]);
    expect(output).toContain('DESIGN-APPROVAL (1)  ← needs Dakota');
  });

  it('stops asking for Dakota once every card in a gate column is approved', () => {
    const output = renderBoard([
      card({
        id: 'M1-04',
        title: 'Congress',
        status: 'design-approval',
        designApproved: true,
        dependsOn: ['M1-03'],
      }),
      card({ id: 'M1-03', title: 'Http', status: 'implementation' }),
    ]);
    expect(output).toContain('DESIGN-APPROVAL (1)  (approved; blocked on dependencies)');
    expect(output).toContain('  M1-04  Congress  ✓ approved  waits on M1-03');
  });
});
