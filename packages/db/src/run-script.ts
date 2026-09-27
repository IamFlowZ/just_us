/**
 * Shared entry-point wrapper for the package's scripts (`migrate`, `reset`, `seed`). Prints a
 * one-line message for expected configuration errors and the full error otherwise, then sets a
 * non-zero exit code. Scripts may write progress to stderr; stdout stays clean for piping.
 */
import { inspect } from 'node:util';
import { DbError } from './errors.js';

const CAUSE_INDENT = '  ';

function indentLines(text: string): string {
  return text
    .split('\n')
    .map((line) => `${CAUSE_INDENT}${line}`)
    .join('\n');
}

/**
 * Formats a script failure for stderr: a `DbError` as one `CODE: message` line; an
 * `AggregateError` as its message followed by each cause, numbered and indented (recursively, so
 * a `DbError` cause still reads as one line); anything else as Node prints it, with its stack and
 * cause chain.
 */
export function formatScriptError(error: unknown): string {
  if (error instanceof DbError) {
    return `${error.code}: ${error.message}`;
  }
  if (error instanceof AggregateError) {
    const headline = error.message.length > 0 ? `${error.name}: ${error.message}` : error.name;
    const causes = error.errors.map((cause: unknown, index: number) =>
      indentLines(`${index + 1}. ${formatScriptError(cause)}`),
    );
    return [headline, ...causes].join('\n');
  }
  return typeof error === 'string' ? error : inspect(error);
}

/** Runs a script's `main`, reporting failures on stderr and through the exit code. */
export function runScript(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(formatScriptError(error));
    process.exitCode = 1;
  });
}
