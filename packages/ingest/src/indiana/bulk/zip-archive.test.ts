import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Result } from '@just-us/shared';
import { describe, expect, it } from 'vitest';
import { readZipArchive } from './zip-archive.js';

/*
 * Fixtures are written by Python's zipfile, the exporter's own writer, from the real Indiana 2026
 * CSV export (trimmed to HB 1065, HB 1032 and SB 164):
 *   zipfile.ZipFile(path, 'w')                                  → in-2026-csv-trimmed.zip (ZIP_STORED)
 *   zipfile.ZipFile(path, 'w', compression=zipfile.ZIP_DEFLATED) + writestr(ZipInfo('IN/'), b'')
 *                                                               → in-2026-csv-trimmed-deflated.zip
 *   out.writestr('README', …) twice                             → in-2026-csv-duplicate-entry.zip
 * Other damage (flipped bytes, zip64 sentinels, flags) is applied to copies in the tests below.
 */
const FIXTURES = join(import.meta.dirname, 'fixtures');
const EOCD_LENGTH = 22;
/** Central-directory field offsets of the first entry (README, written first). */
const CENTRAL_DIRECTORY_FIELDS = {
  flags: 8,
  method: 10,
  compressedSize: 20,
  uncompressedSize: 24,
  name: 46,
  localHeaderOffset: 42,
} as const;
const EXPECTED_ENTRY_COUNT = 16;

function readFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES, name)));
}

function expectOk<Value, Problem>(result: Result<Value, Problem>): Value {
  if (!result.ok) {
    throw new Error(`expected Ok, got ${JSON.stringify(result.error)}`);
  }
  return result.value;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The fixtures carry no archive comment, so the EOCD record is the last 22 bytes. */
function eocdOffset(archive: Uint8Array): number {
  return archive.byteLength - EOCD_LENGTH;
}

function centralDirectoryOffset(archive: Uint8Array): number {
  return viewOf(archive).getUint32(eocdOffset(archive) + 16, true);
}

function withUint16(archive: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = new Uint8Array(archive);
  viewOf(copy).setUint16(offset, value, true);
  return copy;
}

function withUint32(archive: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = new Uint8Array(archive);
  viewOf(copy).setUint32(offset, value, true);
  return copy;
}

const stored = readFixture('in-2026-csv-trimmed.zip');
const readmeField = (field: keyof typeof CENTRAL_DIRECTORY_FIELDS): number =>
  centralDirectoryOffset(stored) + CENTRAL_DIRECTORY_FIELDS[field];

describe('readZipArchive', () => {
  it('reads the exporter-style stored archive: README plus one CSV per table', () => {
    const entries = expectOk(readZipArchive(stored));
    expect(entries.size).toBe(EXPECTED_ENTRY_COUNT);
    expect([...entries.keys()].slice(0, 3)).toEqual([
      'README',
      'IN/2026/IN_2026_bills.csv',
      'IN/2026/IN_2026_bill_abstracts.csv',
    ]);
    expect(new TextDecoder().decode(entries.get('README'))).toBe(
      'Open States Data Export\n\nState: IN\nSession: 2026\nGenerated At: 2026-09-27 23:05:57.623328\nCSV Format Version: 2.1\n',
    );
  });

  it('gives identical contents for the deflated archive and skips its directory entry', () => {
    const storedEntries = expectOk(readZipArchive(stored));
    const deflatedEntries = expectOk(
      readZipArchive(readFixture('in-2026-csv-trimmed-deflated.zip')),
    );
    expect(deflatedEntries.has('IN/')).toBe(false);
    expect([...deflatedEntries.keys()]).toEqual([...storedEntries.keys()]);
    for (const [name, bytes] of storedEntries) {
      expect(deflatedEntries.get(name)).toEqual(bytes);
    }
  });

  it('returns copies that do not alias the input buffer', () => {
    const archive = new Uint8Array(stored);
    const entries = expectOk(readZipArchive(archive));
    const before = new Uint8Array(entries.get('README') ?? []);
    archive.fill(0);
    expect(entries.get('README')).toEqual(before);
  });

  it('reports a flipped data byte as a CRC mismatch', () => {
    const damaged = new Uint8Array(stored);
    const readmeData = Buffer.from(damaged).indexOf('Open States Data Export');
    damaged[readmeData] = (damaged[readmeData] ?? 0) ^ 0x01;
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'crc-mismatch', entry: 'README' },
    });
  });

  it('reports a stored entry whose sizes disagree as a size mismatch', () => {
    const readmeSize = viewOf(stored).getUint32(readmeField('uncompressedSize'), true);
    const damaged = withUint32(stored, readmeField('uncompressedSize'), readmeSize + 1);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'size-mismatch', entry: 'README' },
    });
  });

  it('reports an archive cut before its central directory as truncated', () => {
    const half = Math.floor(stored.byteLength / 2);
    const truncated = new Uint8Array([
      ...stored.subarray(0, half),
      ...stored.subarray(eocdOffset(stored)),
    ]);
    expect(readZipArchive(truncated)).toEqual({
      ok: false,
      error: { kind: 'truncated', structure: 'central-directory' },
    });
  });

  it('reports entry data that runs into the central directory as truncated', () => {
    const damaged = withUint32(stored, readmeField('compressedSize'), 10_000_000);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'truncated', structure: 'entry-data' },
    });
  });

  it('reports a local header that is not where the directory says as truncated', () => {
    const damaged = withUint32(stored, readmeField('localHeaderOffset'), 1);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'truncated', structure: 'local-header' },
    });
  });

  it('rejects a zip64 size sentinel in the central directory', () => {
    const damaged = withUint32(stored, readmeField('compressedSize'), 0xffffffff);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'unsupported', feature: 'zip64', entry: 'README' },
    });
  });

  it('rejects a zip64 entry-count sentinel in the end-of-central-directory record', () => {
    const damaged = withUint16(stored, eocdOffset(stored) + 10, 0xffff);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'unsupported', feature: 'zip64', entry: null },
    });
  });

  it('rejects a multi-disk archive', () => {
    const damaged = withUint16(stored, eocdOffset(stored) + 4, 1);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'unsupported', feature: 'multi-disk', entry: null },
    });
  });

  it('rejects an entry with the encryption flag', () => {
    const flags = viewOf(stored).getUint16(readmeField('flags'), true);
    const damaged = withUint16(stored, readmeField('flags'), flags | 0x0001);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'unsupported', feature: 'encrypted', entry: 'README' },
    });
  });

  it('rejects a compression method other than stored or deflate', () => {
    const damaged = withUint16(stored, readmeField('method'), 99);
    expect(readZipArchive(damaged)).toEqual({
      ok: false,
      error: { kind: 'unsupported', feature: 'compression-method', entry: 'README' },
    });
  });

  it('rejects an archive that repeats an entry name', () => {
    expect(readZipArchive(readFixture('in-2026-csv-duplicate-entry.zip'))).toEqual({
      ok: false,
      error: { kind: 'duplicate-entry', entry: 'README' },
    });
  });

  it('rejects an archive whose declared contents exceed the limit, before inflating anything', () => {
    const entries = expectOk(readZipArchive(stored));
    const totalBytes = [...entries.values()].reduce((total, bytes) => total + bytes.byteLength, 0);
    expect(readZipArchive(stored, { maxUncompressedBytes: totalBytes - 1 })).toEqual({
      ok: false,
      error: { kind: 'too-large', totalBytes },
    });
    expect(readZipArchive(stored, { maxUncompressedBytes: totalBytes }).ok).toBe(true);
  });

  it('reports bytes without an end-of-central-directory record as not a zip', () => {
    expect(readZipArchive(new TextEncoder().encode('id,identifier\r\nnot,a zip\r\n'))).toEqual({
      ok: false,
      error: { kind: 'not-a-zip' },
    });
    expect(readZipArchive(new Uint8Array(0))).toEqual({ ok: false, error: { kind: 'not-a-zip' } });
  });

  it('decodes names without the UTF-8 flag as CP437', () => {
    // 'README' → 'R\x81ADME' in the central directory; 0x81 is 'ü' in CP437.
    const damaged = new Uint8Array(stored);
    damaged[readmeField('name') + 1] = 0x81;
    const entries = expectOk(readZipArchive(damaged));
    expect(entries.has('RüADME')).toBe(true);
    expect(entries.has('README')).toBe(false);
  });
});
