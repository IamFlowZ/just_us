/**
 * Entry-point wrapper for the web package's scripts: prints `CODE: message` for the project's own
 * errors and the full error otherwise on stderr, then sets a non-zero exit code.
 */
import { inspect } from 'node:util';
import { isJustUsError } from '@just-us/shared';

/** Formats a script failure for stderr. Never includes a connection string: errors carry none. */
export function formatWebScriptError(error: unknown): string {
  if (isJustUsError(error)) {
    return `${error.code}: ${error.message}`;
  }
  return typeof error === 'string' ? error : inspect(error);
}

/** Runs a script's `main`, reporting failures on stderr and through the exit code. */
export function runWebScript(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    console.error(formatWebScriptError(error));
    process.exitCode = 1;
  });
}
