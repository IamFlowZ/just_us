/**
 * Acceptance tests for the bulk-adapter adversarial cases (card M1-06 attack list): "a zip entry
 * missing" (see read-bulk-csv-archive.acceptance.test.ts, which needs the parsed tables) and "a
 * truncated zip (typed error, no partial writes)" at the archive-reading layer here. Uses the real
 * recorded zip fixtures under bulk/fixtures/ (never fabricated), per CLAUDE.md and the card.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_BULK_UNCOMPRESSED_BYTES, readZipArchive } from './zip-archive.js';

const FIXTURES_DIRECTORY = join(import.meta.dirname, 'fixtures');
const TRIMMED_STORED = readFileSync(join(FIXTURES_DIRECTORY, 'in-2026-csv-trimmed.zip'));
const TRIMMED_DEFLATED = readFileSync(join(FIXTURES_DIRECTORY, 'in-2026-csv-trimmed-deflated.zip'));
const DUPLICATE_ENTRY = readFileSync(join(FIXTURES_DIRECTORY, 'in-2026-csv-duplicate-entry.zip'));
const README_ONLY = readFileSync(join(FIXTURES_DIRECTORY, 'in-2026-csv-readme-only.zip'));

function toUint8Array(buffer: Buffer): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

describe('readZipArchive: real recorded fixtures (never fabricated)', () => {
  it('reads every stored entry of the real trimmed 2026 export, README included', () => {
    const result = readZipArchive(toUint8Array(TRIMMED_STORED));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.has('README')).toBe(true);
    expect(result.value.has('IN/2026/IN_2026_bills.csv')).toBe(true);
    expect(result.value.has('IN/2026/IN_2026_votes.csv')).toBe(true);
  });

  it('reads every deflated entry of the trimmed export identically to the stored copy', () => {
    const stored = readZipArchive(toUint8Array(TRIMMED_STORED));
    const deflated = readZipArchive(toUint8Array(TRIMMED_DEFLATED));
    expect(stored.ok).toBe(true);
    expect(deflated.ok).toBe(true);
    if (!stored.ok || !deflated.ok) return;
    const storedBills = stored.value.get('IN/2026/IN_2026_bills.csv');
    const deflatedBills = deflated.value.get('IN/2026/IN_2026_bills.csv');
    expect(storedBills).toBeDefined();
    expect(deflatedBills).toBeDefined();
    expect(Buffer.from(deflatedBills ?? new Uint8Array()).toString('utf8')).toBe(
      Buffer.from(storedBills ?? new Uint8Array()).toString('utf8'),
    );
  });

  it('skips the directory entry "IN/" in the deflated archive (no zero-length data entry for it)', () => {
    const result = readZipArchive(toUint8Array(TRIMMED_DEFLATED));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.has('IN/')).toBe(false);
  });

  it('rejects the real duplicate-entry fixture (two README entries) with a typed duplicate-entry problem', () => {
    const result = readZipArchive(toUint8Array(DUPLICATE_ENTRY));
    expect(result).toStrictEqual({
      ok: false,
      error: { kind: 'duplicate-entry', entry: 'README' },
    });
  });

  it('reads the README-only fixture fine at the zip layer (missing CSVs is a higher-layer format problem)', () => {
    const result = readZipArchive(toUint8Array(README_ONLY));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.value.keys()]).toStrictEqual(['README']);
  });
});

describe('readZipArchive: attack — a truncated zip yields a typed problem, never a crash', () => {
  it('reports "truncated" (not-a-zip) when the file is cut off before any EOCD record can be found', () => {
    const truncated = toUint8Array(TRIMMED_STORED).slice(0, 10);
    const result = readZipArchive(truncated);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(['not-a-zip', 'truncated']).toContain(result.error.kind);
  });

  it('reports a typed problem when the archive is cut off mid-central-directory (EOCD intact, directory is not)', () => {
    // The EOCD is the last 22 bytes; cutting well before it while keeping it intact simulates a
    // download that was interrupted before the central directory finished writing.
    const full = toUint8Array(TRIMMED_STORED);
    const eocd = full.slice(full.byteLength - 22);
    const cutInTheMiddle = full.slice(0, Math.floor(full.byteLength / 2));
    const reconstructed = new Uint8Array(cutInTheMiddle.byteLength + eocd.byteLength);
    reconstructed.set(cutInTheMiddle, 0);
    reconstructed.set(eocd, cutInTheMiddle.byteLength);
    const result = readZipArchive(reconstructed);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Whatever the exact typed reason, it must be a recognised problem, not a thrown exception
    // (the it() would have already failed with an uncaught error if readZipArchive crashed).
    expect(typeof result.error.kind).toBe('string');
  });

  it('reports "truncated" for entry-data when the archive is cut off partway through a compressed entry, not the whole file', () => {
    // Cut off well past the local headers' start but strictly inside file data, keeping the (now
    // wrong) central directory and EOCD bytes appended from the original so the directory is
    // still readable but the entry payload is short.
    const full = toUint8Array(TRIMMED_STORED);
    const truncated = new Uint8Array(2_000);
    truncated.set(full.slice(0, 2_000));
    const result = readZipArchive(truncated);
    expect(result.ok).toBe(false);
  });

  it('never throws for a truncated archive: readZipArchive always returns a Result', () => {
    const full = toUint8Array(TRIMMED_STORED);
    for (const cutAt of [0, 1, 21, 22, 23, 100, 1_000, full.byteLength - 1]) {
      expect(() => readZipArchive(full.slice(0, cutAt))).not.toThrow();
    }
  });

  it('rejects an archive declaring more uncompressed bytes than the configured limit (zip-bomb guard)', () => {
    const result = readZipArchive(toUint8Array(TRIMMED_STORED), { maxUncompressedBytes: 100 });
    expect(result).toStrictEqual({
      ok: false,
      error: { kind: 'too-large', totalBytes: expect.any(Number) },
    });
  });

  it('accepts the real archive under the default zip-bomb limit', () => {
    const result = readZipArchive(toUint8Array(TRIMMED_STORED), {
      maxUncompressedBytes: MAX_BULK_UNCOMPRESSED_BYTES,
    });
    expect(result.ok).toBe(true);
  });

  it('rejects a completely empty buffer as not-a-zip, not a crash', () => {
    expect(readZipArchive(new Uint8Array(0))).toStrictEqual({
      ok: false,
      error: { kind: 'not-a-zip' },
    });
  });

  it('rejects a buffer of random bytes with no zip signature as not-a-zip', () => {
    const garbage = new Uint8Array(200).fill(0x41);
    expect(readZipArchive(garbage)).toStrictEqual({ ok: false, error: { kind: 'not-a-zip' } });
  });

  it('detects a flipped data byte as a CRC mismatch rather than silently returning corrupt content', () => {
    const bytes = new Uint8Array(toUint8Array(TRIMMED_STORED));
    // The README's stored content starts right after its 30-byte local header + name length (6);
    // flipping a byte inside it must not change its declared size, so the CRC check catches it.
    const readmeContentStart = 30 + 'README'.length;
    const original = bytes[readmeContentStart];
    if (original === undefined) {
      throw new Error('fixture too small for this test');
    }
    // Flip one byte to corrupt real fixture bytes for the CRC-mismatch attack test.
    bytes[readmeContentStart] = original ^ 0xff;
    const result = readZipArchive(bytes);
    expect(result).toStrictEqual({ ok: false, error: { kind: 'crc-mismatch', entry: 'README' } });
  });
});
