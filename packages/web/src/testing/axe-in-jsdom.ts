/**
 * axe-core inside a jsdom window, for template tests that need no browser. Colour contrast is the
 * only rule disabled: jsdom has no layout or painting, so axe cannot compute it there; the token
 * contrast test (src/design/contrast.test.ts) covers it instead.
 */
import axe from 'axe-core';
import { JSDOM } from 'jsdom';
import { z } from 'zod';

/** WCAG 2.0–2.2 A and AA, plus axe's best practices (landmarks, one h1, region). */
export const AXE_TAGS = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
  'wcag22aa',
  'best-practice',
] as const;

/** Rules turned off in jsdom, with why. Nothing else may be added here without a reason. */
export const RULES_DISABLED_IN_JSDOM = {
  'color-contrast': 'jsdom has no layout; contrast is proven on the tokens instead',
} as const;

export interface AxeFinding {
  readonly ruleId: string;
  readonly impact: string | null;
  readonly targets: readonly string[];
  readonly help: string;
}

/** The parts of axe's result the helper reads, parsed at the boundary with the jsdom window. */
const axeResultsSchema = z.object({
  violations: z.array(
    z.object({
      id: z.string(),
      impact: z.string().nullable().optional(),
      help: z.string(),
      nodes: z.array(z.object({ target: z.array(z.unknown()) })),
    }),
  ),
});

interface WindowWithAxe {
  readonly axe: {
    run(context: unknown, options: unknown): Promise<unknown>;
  };
}

function hasAxe(window: object): window is WindowWithAxe {
  return 'axe' in window;
}

/** Runs axe over a full HTML document in a fresh jsdom window and returns every violation. */
export async function runAxeOnHtml(html: string): Promise<readonly AxeFinding[]> {
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    dom.window.eval(axe.source);
    if (!hasAxe(dom.window)) {
      throw new Error('axe-core did not install itself in the jsdom window');
    }
    const rules = Object.fromEntries(
      Object.keys(RULES_DISABLED_IN_JSDOM).map((ruleId) => [ruleId, { enabled: false }]),
    );
    const results = axeResultsSchema.parse(
      await dom.window.axe.run(dom.window.document, {
        runOnly: { type: 'tag', values: [...AXE_TAGS] },
        rules,
        resultTypes: ['violations'],
      }),
    );
    return results.violations.map((violation) => ({
      ruleId: violation.id,
      impact: violation.impact ?? null,
      targets: violation.nodes.flatMap((node) => node.target.map(String)),
      help: violation.help,
    }));
  } finally {
    dom.window.close();
  }
}

/** One line per finding, for assertion messages. */
export function describeAxeFindings(findings: readonly AxeFinding[]): string {
  return findings
    .map(
      (finding) =>
        `${finding.ruleId} (${finding.impact ?? 'no impact'}): ${finding.help} at ${finding.targets.join(', ')}`,
    )
    .join('\n');
}
