import { describe, expect, it } from 'vitest';
import { renderMissText } from '../command/render-lookup-report.js';
import { describeNoMatchGuidance } from './no-match-guidance.js';

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

describe('the CLI text and the shared guidance say the same words', () => {
  it.each([
    [['current', 'census2020'] as const],
    [['current'] as const],
    [['census2020'] as const],
  ])('benchmarks tried %j: the CLI text, unwrapped, is the guidance in order', (tried) => {
    const guidance = describeNoMatchGuidance([...tried]);
    const cli = collapse(renderMissText({ kind: 'no-match', benchmarksTried: [...tried] }));
    const expected = [
      guidance.searched,
      guidance.lead,
      `1. ${guidance.steps[0]}`,
      `2. ${guidance.steps[1]}`,
      guidance.closing,
    ].join(' ');
    expect(cli).toBe(collapse(expected));
  });

  it('embeds only the two fixed public examples', () => {
    const text = renderMissText({ kind: 'no-match', benchmarksTried: ['current', 'census2020'] });
    expect(text).toContain('200 W Washington St, Indianapolis, IN 46204');
    expect(text).toContain('W Washington St & N Capitol Ave, Indianapolis, IN 46204');
  });
});
