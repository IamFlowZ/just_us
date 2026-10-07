/**
 * Shared entry-point wrapper for the package's scripts (`migrate`, `reset`, `seed`,
 * `clean-test-databases`). Prints `CODE: message` for the project's own errors (configuration,
 * usage, refusals) and the full error otherwise, then sets a non-zero exit code. Scripts may write
 * progress to stderr; stdout stays clean for piping.
 */
import { inspect } from 'node:util';
import { isJustUsError } from '@just-us/shared';

const CAUSE_INDENT = '  ';

function indentLines(text: string): string {
  return text
    .split('\n')
    .map((line) => `${CAUSE_INDENT}${line}`)
    .join('\n');
}

/**
 * Formats a script failure for stderr: any `JustUsError` (`DbError`, `EnvValidationError`, ...) as
 * `CODE: message`; an `AggregateError` as its message followed by each cause, numbered and indented
 * (recursively, so a `JustUsError` cause still reads as `CODE: message`); anything else as Node
 * prints it, with its stack and cause chain.
 */
export function formatScriptError(error: unknown): string {
  if (isJustUsError(error)) {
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
