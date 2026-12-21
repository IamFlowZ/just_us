import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random.js';
import {
  REDACTED_ADDRESS_PLACEHOLDER,
  redactSerializedLogLine,
  scrubStreetAddresses,
} from './redaction.js';
import {
  addressCaseText,
  decodeForCheck,
  encodeForFuzz,
  FUZZ_ENCODINGS,
  type FuzzEncoding,
  generateAddressCase,
  generateInnocentLine,
  innocentDisplayTitles,
  MAX_GENERATED_LINE_LENGTH,
} from './testing/address-grammar.js';
import {
  DISPLAY_FORM_ALTERED_IDENTIFIERS,
  loadBillTitleSamples,
} from './testing/bill-title-samples.js';
import { assertLinearWork, measureWork } from './testing/linear-work.js';
import type { WorkMeter } from './work-meter.js';

/**
 * Property test of the street-address scrubber over a grammar of synthetic addresses (M1-11, card
 * AC 4; design §8.1). Deterministic: a fixed seed and fixed case counts, so every run of
 * `just check` scrubs exactly the same strings, and the cost is a fixed number of scrubs with no
 * wall-clock assertion (work is held to the counted linear bound instead).
 *
 * Every address is invented (`testing/address-grammar.ts`). A failure names the seed, the case
 * index, the encoding and the generated string, so it can be replayed by hand.
 */

const REDACTION_FUZZ_SEED = 20_261_221;
const ADDRESS_CASE_COUNT = 2_000;
const INNOCENT_CASE_COUNT = 1_000;
/** Failures listed in one report; the first few are enough to diagnose a rule. */
const MAX_REPORTED_FAILURES = 20;

interface FuzzFailure {
  readonly seed: number;
  readonly caseIndex: number;
  readonly encoding: FuzzEncoding;
  readonly generated: string;
  readonly problem: string;
  readonly output: string;
}

/** What the logger would do with an encoded case: the line hook for a serialised line, else the scrubber. */
function scrubEncoded(encoded: string, encoding: FuzzEncoding, meter?: WorkMeter): string {
  return encoding === 'double-serialised'
    ? redactSerializedLogLine(encoded, meter)
    : scrubStreetAddresses(encoded, meter);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whether `token` survives in `text` as a whole token, in any case. */
function containsToken(text: string, token: string): boolean {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(token)}(?![A-Za-z0-9])`, 'i').test(text);
}

describe('scrubStreetAddresses — grammar fuzz (seeded)', () => {
  it(`redacts ${ADDRESS_CASE_COUNT} generated addresses whole in every encoding, keeps the text before them, is idempotent and linear`, () => {
    const random = createSeededRandom(REDACTION_FUZZ_SEED);
    const failures: FuzzFailure[] = [];
    for (let caseIndex = 0; caseIndex < ADDRESS_CASE_COUNT; caseIndex += 1) {
      const encoding = FUZZ_ENCODINGS[caseIndex % FUZZ_ENCODINGS.length] ?? 'none';
      const generated = generateAddressCase(random, encoding);
      const text = addressCaseText(generated);
      const encoded = encodeForFuzz(text, encoding);
      const output = scrubEncoded(encoded, encoding);
      const decoded = decodeForCheck(output, encoding);
      const report = (problem: string): void => {
        failures.push({
          seed: REDACTION_FUZZ_SEED,
          caseIndex,
          encoding,
          generated: text,
          problem,
          output,
        });
      };

      if (text.length >= MAX_GENERATED_LINE_LENGTH) {
        report(`generated text is ${text.length} code units`);
      }
      const survivors = generated.sensitiveTokens.filter((token) => containsToken(decoded, token));
      if (survivors.length > 0) {
        report(`sensitive tokens survived: ${survivors.join(', ')}`);
      }
      if (!decoded.includes(REDACTED_ADDRESS_PLACEHOLDER)) {
        report('no placeholder in the output');
      }
      const prefixSurvived =
        encoding === 'double-serialised'
          ? decoded.startsWith(generated.prefix)
          : output.startsWith(encodeForFuzz(generated.prefix, encoding));
      if (!prefixSurvived) {
        report('the text before the address was altered');
      }
      if (scrubEncoded(output, encoding) !== output) {
        report('scrubbing the output again changed it');
      }
      try {
        assertLinearWork(
          measureWork((meter) => scrubEncoded(encoded, encoding, meter)),
          encoded.length,
        );
      } catch (error) {
        report(error instanceof Error ? error.message : String(error));
      }
    }
    expect(failures.slice(0, MAX_REPORTED_FAILURES)).toEqual([]);
  });

  it(`keeps ${INNOCENT_CASE_COUNT} generated innocent lines byte for byte, plain and percent-encoded`, () => {
    const random = createSeededRandom(REDACTION_FUZZ_SEED);
    const displayTitles = innocentDisplayTitles(
      loadBillTitleSamples().rows,
      DISPLAY_FORM_ALTERED_IDENTIFIERS,
    );
    expect(displayTitles.length).toBeGreaterThan(100);
    const failures: FuzzFailure[] = [];
    for (let caseIndex = 0; caseIndex < INNOCENT_CASE_COUNT; caseIndex += 1) {
      const line = generateInnocentLine(random, displayTitles);
      for (const encoding of ['none', 'percent-once'] as const) {
        const encoded = encodeForFuzz(line, encoding);
        const output = scrubStreetAddresses(encoded);
        if (output !== encoded || line.length >= MAX_GENERATED_LINE_LENGTH) {
          failures.push({
            seed: REDACTION_FUZZ_SEED,
            caseIndex,
            encoding,
            generated: line,
            problem: output !== encoded ? 'innocent line altered' : 'line too long',
            output,
          });
        }
      }
    }
    expect(failures.slice(0, MAX_REPORTED_FAILURES)).toEqual([]);
  });
});
