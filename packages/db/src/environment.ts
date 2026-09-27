/**
 * Environment access for the scripts and test helpers. The rest of the package never reads
 * `process.env`; connection strings are passed in explicitly.
 */
import { DatabaseConfigurationError } from './errors.js';

/** Reads an environment variable, failing fast with an actionable message when it is unset. */
export function readRequiredEnvironmentVariable(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim().length === 0) {
    throw new DatabaseConfigurationError(
      `${name} is not set. Copy .env.example to .env (just loads it automatically) or export ${name} before running this command.`,
    );
  }
  return value;
}
