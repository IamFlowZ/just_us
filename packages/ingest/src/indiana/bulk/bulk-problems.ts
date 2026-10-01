/**
 * Typed problems the pure bulk layers return (design §3.5). Plain data, safe to log: file and
 * entry names, line numbers, and short messages only.
 */

/** Why a zip archive could not be read. */
export type ZipArchiveProblem =
  /** No end-of-central-directory record. */
  | { readonly kind: 'not-a-zip' }
  | {
      readonly kind: 'truncated';
      readonly structure: 'eocd' | 'central-directory' | 'local-header' | 'entry-data';
    }
  | {
      readonly kind: 'unsupported';
      readonly feature: 'zip64' | 'multi-disk' | 'encrypted' | 'compression-method';
      readonly entry: string | null;
    }
  | {
      readonly kind: 'crc-mismatch' | 'size-mismatch' | 'duplicate-entry';
      readonly entry: string;
    }
  | { readonly kind: 'too-large'; readonly totalBytes: number };

/** A CSV syntax error, with the 1-based physical line it starts on. */
export interface CsvSyntaxProblem {
  readonly line: number;
  readonly message: string;
}

/** A Python literal (list repr or boolean) that could not be parsed. */
export interface PythonLiteralProblem {
  readonly literal: string;
  readonly message: string;
}

/** Why a bulk CSV archive's contents do not match the exporter's format. */
export type BulkFormatProblem =
  /** README missing, unparseable, wrong state, or format major version other than 2. */
  | { readonly kind: 'readme'; readonly message: string }
  | { readonly kind: 'missing-file'; readonly file: string }
  | { readonly kind: 'missing-columns'; readonly file: string; readonly columns: readonly string[] }
  | { readonly kind: 'csv-syntax'; readonly file: string; readonly problem: CsvSyntaxProblem }
  /** Not valid UTF-8. */
  | { readonly kind: 'encoding'; readonly file: string };

/** One-line description of a zip problem, for error messages. */
export function describeZipArchiveProblem(problem: ZipArchiveProblem): string {
  switch (problem.kind) {
    case 'not-a-zip':
      return 'not a zip archive (no end-of-central-directory record)';
    case 'truncated':
      return `truncated archive (${problem.structure})`;
    case 'unsupported':
      return `unsupported zip feature ${problem.feature}${problem.entry === null ? '' : ` in ${problem.entry}`}`;
    case 'crc-mismatch':
      return `CRC-32 mismatch in ${problem.entry}`;
    case 'size-mismatch':
      return `size mismatch in ${problem.entry}`;
    case 'duplicate-entry':
      return `duplicate entry ${problem.entry}`;
    case 'too-large':
      return `archive expands to more than the limit (${problem.totalBytes} bytes)`;
  }
}

/** One-line description of a bulk format problem, for error messages. */
export function describeBulkFormatProblem(problem: BulkFormatProblem): string {
  switch (problem.kind) {
    case 'readme':
      return `README: ${problem.message}`;
    case 'missing-file':
      return `missing file ${problem.file}`;
    case 'missing-columns':
      return `${problem.file} lacks columns ${problem.columns.join(', ')}`;
    case 'csv-syntax':
      return `${problem.file} line ${problem.problem.line}: ${problem.problem.message}`;
    case 'encoding':
      return `${problem.file} is not valid UTF-8`;
  }
}
