/**
 * A dependency-free zip reader for the Open States bulk session archives (design §3.5, §9). The
 * exporter writes plain `zipfile.ZipFile(path, "w")` archives (ZIP_STORED); Node 24 supplies the
 * two hard parts for deflated archives, `zlib.inflateRawSync` and `zlib.crc32`. The reader walks the
 * central directory, locates each entry's data through its local header, and verifies every size and
 * CRC. Every offset is bounds-checked before it is read, and the declared uncompressed total is
 * capped before anything is inflated, so a hostile archive yields a typed problem, never a crash or
 * an unbounded allocation.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { err, ok, type Result } from '@just-us/shared';
import type { ZipArchiveProblem } from './bulk-problems.js';

/** Zip-bomb guard: 512 MiB, about twenty times an expected session's uncompressed size. */
export const MAX_BULK_UNCOMPRESSED_BYTES = 536_870_912;

/** Options for {@link readZipArchive}. */
export interface ReadZipArchiveOptions {
  /** Default {@link MAX_BULK_UNCOMPRESSED_BYTES}; tests pass a small limit. */
  readonly maxUncompressedBytes?: number;
}

/** Record signatures (little-endian uint32). */
const ZIP_SIGNATURES = {
  endOfCentralDirectory: 0x06054b50,
  zip64EndOfCentralDirectoryLocator: 0x07064b50,
  centralDirectoryHeader: 0x02014b50,
  localFileHeader: 0x04034b50,
} as const;

/** Fixed record lengths, before their variable-length name, extra and comment fields. */
const ZIP_RECORD_LENGTHS = {
  endOfCentralDirectory: 22,
  zip64EndOfCentralDirectoryLocator: 20,
  centralDirectoryHeader: 46,
  localFileHeader: 30,
} as const;

/** The EOCD comment can be at most this long, which bounds the backwards scan (22 + 65,535 bytes). */
const MAX_ZIP_COMMENT_LENGTH = 0xffff;
/** Field values that mean "the real value is in a zip64 record". */
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;

/** Compression methods this reader supports. */
const ZIP_COMPRESSION_METHODS = { stored: 0, deflate: 8 } as const;

/** General-purpose flag bits. */
const ZIP_FLAGS = {
  encrypted: 0x0001,
  strongEncryption: 0x0040,
  utf8Names: 0x0800,
  maskedHeaderValues: 0x2000,
} as const;
const ANY_ENCRYPTION_FLAG =
  ZIP_FLAGS.encrypted | ZIP_FLAGS.strongEncryption | ZIP_FLAGS.maskedHeaderValues;

/** zlib error codes and the problem each one means. */
const ZLIB_OUTPUT_TOO_LARGE_CODE = 'ERR_BUFFER_TOO_LARGE';
const ZLIB_TRUNCATED_INPUT_CODE = 'Z_BUF_ERROR';
const ZLIB_ERROR_CODE_PREFIX = 'Z_';

/** CP437, the zip default for names without the UTF-8 flag: characters for bytes 0x80–0xFF. */
const CP437_HIGH_HALF =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const ASCII_LIMIT = 0x80;

const utf8NameDecoder = new TextDecoder('utf-8');

/** The end-of-central-directory fields this reader uses. */
interface EndOfCentralDirectory {
  readonly offset: number;
  readonly entryCount: number;
  readonly centralDirectorySize: number;
  readonly centralDirectoryOffset: number;
}

/** One central-directory entry. */
interface CentralDirectoryEntry {
  readonly name: string;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
  readonly isDirectory: boolean;
}

function decodeEntryName(bytes: Uint8Array, flags: number): string {
  if ((flags & ZIP_FLAGS.utf8Names) !== 0) {
    return utf8NameDecoder.decode(bytes);
  }
  return Array.from(bytes, (byte) =>
    byte < ASCII_LIMIT ? String.fromCharCode(byte) : (CP437_HIGH_HALF[byte - ASCII_LIMIT] ?? ''),
  ).join('');
}

/**
 * The offset of the end-of-central-directory record: the last signature in the final 65,557 bytes
 * whose comment fits inside the archive.
 */
function findEndOfCentralDirectory(view: DataView): Result<number, ZipArchiveProblem> {
  const length = view.byteLength;
  if (length < ZIP_RECORD_LENGTHS.endOfCentralDirectory) {
    return err({ kind: 'not-a-zip' });
  }
  const lowestOffset = Math.max(
    0,
    length - ZIP_RECORD_LENGTHS.endOfCentralDirectory - MAX_ZIP_COMMENT_LENGTH,
  );
  let sawCandidateCutShort = false;
  for (
    let offset = length - ZIP_RECORD_LENGTHS.endOfCentralDirectory;
    offset >= lowestOffset;
    offset -= 1
  ) {
    if (view.getUint32(offset, true) !== ZIP_SIGNATURES.endOfCentralDirectory) {
      continue;
    }
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + ZIP_RECORD_LENGTHS.endOfCentralDirectory + commentLength <= length) {
      return ok(offset);
    }
    sawCandidateCutShort = true;
  }
  return err(
    sawCandidateCutShort ? { kind: 'truncated', structure: 'eocd' } : { kind: 'not-a-zip' },
  );
}

function readEndOfCentralDirectory(
  view: DataView,
  offset: number,
): Result<EndOfCentralDirectory, ZipArchiveProblem> {
  const diskNumber = view.getUint16(offset + 4, true);
  const centralDirectoryDisk = view.getUint16(offset + 6, true);
  const entriesOnThisDisk = view.getUint16(offset + 8, true);
  const entryCount = view.getUint16(offset + 10, true);
  const centralDirectorySize = view.getUint32(offset + 12, true);
  const centralDirectoryOffset = view.getUint32(offset + 16, true);
  const locatorOffset = offset - ZIP_RECORD_LENGTHS.zip64EndOfCentralDirectoryLocator;
  const hasZip64Locator =
    locatorOffset >= 0 &&
    view.getUint32(locatorOffset, true) === ZIP_SIGNATURES.zip64EndOfCentralDirectoryLocator;
  if (
    hasZip64Locator ||
    [diskNumber, centralDirectoryDisk, entriesOnThisDisk, entryCount].includes(ZIP64_SENTINEL_16) ||
    centralDirectorySize === ZIP64_SENTINEL_32 ||
    centralDirectoryOffset === ZIP64_SENTINEL_32
  ) {
    return err({ kind: 'unsupported', feature: 'zip64', entry: null });
  }
  if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnThisDisk !== entryCount) {
    return err({ kind: 'unsupported', feature: 'multi-disk', entry: null });
  }
  if (centralDirectoryOffset + centralDirectorySize > offset) {
    return err({ kind: 'truncated', structure: 'central-directory' });
  }
  return ok({ offset, entryCount, centralDirectorySize, centralDirectoryOffset });
}

function readCentralDirectory(
  archive: Uint8Array,
  view: DataView,
  directory: EndOfCentralDirectory,
): Result<readonly CentralDirectoryEntry[], ZipArchiveProblem> {
  const truncated: ZipArchiveProblem = { kind: 'truncated', structure: 'central-directory' };
  const end = directory.centralDirectoryOffset + directory.centralDirectorySize;
  const entries: CentralDirectoryEntry[] = [];
  let cursor = directory.centralDirectoryOffset;
  for (let index = 0; index < directory.entryCount; index += 1) {
    if (
      cursor + ZIP_RECORD_LENGTHS.centralDirectoryHeader > end ||
      view.getUint32(cursor, true) !== ZIP_SIGNATURES.centralDirectoryHeader
    ) {
      return err(truncated);
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const diskNumberStart = view.getUint16(cursor + 34, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);
    const nameStart = cursor + ZIP_RECORD_LENGTHS.centralDirectoryHeader;
    const next = nameStart + nameLength + extraLength + commentLength;
    if (next > end) {
      return err(truncated);
    }
    const name = decodeEntryName(archive.subarray(nameStart, nameStart + nameLength), flags);
    if (
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localHeaderOffset === ZIP64_SENTINEL_32 ||
      diskNumberStart === ZIP64_SENTINEL_16
    ) {
      return err({ kind: 'unsupported', feature: 'zip64', entry: name });
    }
    if (diskNumberStart !== 0) {
      return err({ kind: 'unsupported', feature: 'multi-disk', entry: name });
    }
    if ((flags & ANY_ENCRYPTION_FLAG) !== 0) {
      return err({ kind: 'unsupported', feature: 'encrypted', entry: name });
    }
    const isDirectory = name.endsWith('/');
    if (
      !isDirectory &&
      method !== ZIP_COMPRESSION_METHODS.stored &&
      method !== ZIP_COMPRESSION_METHODS.deflate
    ) {
      return err({ kind: 'unsupported', feature: 'compression-method', entry: name });
    }
    entries.push({
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory,
    });
    cursor = next;
  }
  return ok(entries);
}

function readErrorCode(error: unknown): string | null {
  return error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null;
}

function inflateEntry(
  entry: CentralDirectoryEntry,
  compressed: Uint8Array,
): Result<Uint8Array, ZipArchiveProblem> {
  try {
    // maxOutputLength must be >= 1; an empty entry is caught by the size check below.
    const inflated = inflateRawSync(compressed, {
      maxOutputLength: Math.max(1, entry.uncompressedSize),
    });
    // A standalone copy: zlib results can be views into a larger pooled buffer.
    return ok(new Uint8Array(inflated));
  } catch (error) {
    const code = readErrorCode(error);
    if (code === ZLIB_OUTPUT_TOO_LARGE_CODE) {
      return err({ kind: 'size-mismatch', entry: entry.name });
    }
    if (code === ZLIB_TRUNCATED_INPUT_CODE) {
      return err({ kind: 'truncated', structure: 'entry-data' });
    }
    if (code?.startsWith(ZLIB_ERROR_CODE_PREFIX) === true) {
      // Any other zlib failure means the compressed bytes are corrupt.
      return err({ kind: 'crc-mismatch', entry: entry.name });
    }
    throw error;
  }
}

function extractEntry(
  archive: Uint8Array,
  view: DataView,
  entry: CentralDirectoryEntry,
  centralDirectoryOffset: number,
): Result<Uint8Array, ZipArchiveProblem> {
  const local = entry.localHeaderOffset;
  if (
    local + ZIP_RECORD_LENGTHS.localFileHeader > centralDirectoryOffset ||
    view.getUint32(local, true) !== ZIP_SIGNATURES.localFileHeader
  ) {
    return err({ kind: 'truncated', structure: 'local-header' });
  }
  const localNameLength = view.getUint16(local + 26, true);
  const localExtraLength = view.getUint16(local + 28, true);
  const dataStart = local + ZIP_RECORD_LENGTHS.localFileHeader + localNameLength + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > centralDirectoryOffset) {
    return err({ kind: 'truncated', structure: 'entry-data' });
  }
  const compressed = archive.subarray(dataStart, dataEnd);
  let data: Uint8Array;
  if (entry.method === ZIP_COMPRESSION_METHODS.stored) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      return err({ kind: 'size-mismatch', entry: entry.name });
    }
    // A copy, so the result never aliases the caller's buffer.
    data = new Uint8Array(compressed);
  } else {
    const inflated = inflateEntry(entry, compressed);
    if (!inflated.ok) {
      return inflated;
    }
    data = inflated.value;
  }
  if (data.byteLength !== entry.uncompressedSize) {
    return err({ kind: 'size-mismatch', entry: entry.name });
  }
  if (crc32(data) !== entry.crc) {
    return err({ kind: 'crc-mismatch', entry: entry.name });
  }
  return ok(data);
}

/**
 * Reads every file entry of a zip archive into memory, keyed by its name in central-directory order.
 * EOCD scan (last 65,557 bytes) → central directory → per entry: the local header's name and extra
 * lengths locate the data; method 0 copies, method 8 inflates (`maxOutputLength` = declared size);
 * size and CRC-32 are verified. Directory entries are skipped. Names are UTF-8 when the entry's
 * UTF-8 flag is set and CP437 otherwise.
 *
 * Problems, all returned rather than thrown: `not-a-zip` (no end-of-central-directory record);
 * `truncated` (a structure is cut short or not where the directory says; a cut-short deflate stream
 * reports `entry-data`); `unsupported` (zip64, multi-disk, encryption, a method other than 0 or 8);
 * `crc-mismatch` (corrupt data, including an undecodable deflate stream); `size-mismatch`;
 * `duplicate-entry`; `too-large` (declared uncompressed total above the limit, checked before
 * anything is inflated).
 */
export function readZipArchive(
  archive: Uint8Array,
  options: ReadZipArchiveOptions = {},
): Result<ReadonlyMap<string, Uint8Array>, ZipArchiveProblem> {
  const maxUncompressedBytes = options.maxUncompressedBytes ?? MAX_BULK_UNCOMPRESSED_BYTES;
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const eocdOffset = findEndOfCentralDirectory(view);
  if (!eocdOffset.ok) {
    return eocdOffset;
  }
  const directory = readEndOfCentralDirectory(view, eocdOffset.value);
  if (!directory.ok) {
    return directory;
  }
  const centralDirectory = readCentralDirectory(archive, view, directory.value);
  if (!centralDirectory.ok) {
    return centralDirectory;
  }
  const files = centralDirectory.value.filter((entry) => !entry.isDirectory);
  const seenNames = new Set<string>();
  for (const entry of files) {
    if (seenNames.has(entry.name)) {
      return err({ kind: 'duplicate-entry', entry: entry.name });
    }
    seenNames.add(entry.name);
  }
  const totalBytes = files.reduce((total, entry) => total + entry.uncompressedSize, 0);
  if (totalBytes > maxUncompressedBytes) {
    return err({ kind: 'too-large', totalBytes });
  }
  const contents = new Map<string, Uint8Array>();
  for (const entry of files) {
    const data = extractEntry(archive, view, entry, directory.value.centralDirectoryOffset);
    if (!data.ok) {
      return data;
    }
    contents.set(entry.name, data.value);
  }
  return ok(contents);
}
