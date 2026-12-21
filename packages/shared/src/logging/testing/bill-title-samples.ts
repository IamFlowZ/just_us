import { readFileSync } from 'node:fs';
import { z } from 'zod';

/**
 * Real bill titles recorded for the redaction false-positive tests (M1-11): a read-only
 * `SELECT identifier, title` over dev `justus` (`bills` joined to `legislative_sessions`, the 119th
 * Congress and Indiana's 2026 Regular Session, 3,928 bills) on 2026-12-21, trimmed to the titles an
 * address pattern could plausibly touch, plus every title the scrubber altered then.
 */
const BILL_TITLE_SAMPLES_PATH = new URL('../fixtures/bill-title-samples.json', import.meta.url);

const billTitleSampleSchema = z.object({
  session: z.string().min(1),
  identifier: z.string().min(1),
  title: z.string().min(1),
});

const billTitleSamplesFileSchema = z.object({
  recordedOn: z.iso.date(),
  source: z.string().min(1),
  universeBillCount: z.number().int().positive(),
  trimmedTo: z.string().min(1),
  rows: z.array(billTitleSampleSchema).min(1),
});

/** One recorded bill: its session name, identifier (`H.R. 703`, `HCR 4`) and title. */
export type BillTitleSample = z.infer<typeof billTitleSampleSchema>;

/** The recorded fixture, parsed. */
export type BillTitleSamples = z.infer<typeof billTitleSamplesFileSchema>;

/** Reads and parses the recorded bill titles (throws a ZodError if the file is malformed). */
export function loadBillTitleSamples(): BillTitleSamples {
  return billTitleSamplesFileSchema.parse(
    JSON.parse(readFileSync(BILL_TITLE_SAMPLES_PATH, 'utf8')),
  );
}

/** How a bill is displayed next to its identifier (CLI report, page headings): `HR 4 Commemorating …`. */
export function billDisplayForm(sample: BillTitleSample): string {
  return `${sample.identifier} ${sample.title}`;
}
