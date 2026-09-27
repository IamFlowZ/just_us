import type { z } from 'zod';
import { JustUsError, SHARED_ERROR_CODES } from '../errors/just-us-error.js';
import { type Env, envSchema } from './env-schema.js';

/** Problem reported for a variable that is not set at all. */
export const MISSING_ENV_PROBLEM = 'missing' as const;

/** Problem reported for a required variable that is set to a blank string. */
export const EMPTY_ENV_PROBLEM = 'must not be empty' as const;

/** Variable name used when zod reports an issue about the source object itself. */
const ENVIRONMENT_ROOT_NAME = '(environment)';

/** One problem with one variable. Never includes the variable's value. */
export interface EnvIssue {
  readonly variable: string;
  /** `missing` when unset, `must not be empty` when blank but required, otherwise the zod message. */
  readonly problem: string;
}

function formatEnvIssues(issues: readonly EnvIssue[]): string {
  const noun = issues.length === 1 ? 'problem' : 'problems';
  const header = `Invalid environment (${issues.length} ${noun}). Copy .env.example to .env and fill in:`;
  return [header, ...issues.map((issue) => `  - ${issue.variable}: ${issue.problem}`)].join('\n');
}

/** Thrown by {@link loadEnv}. `issues` and the message name every bad variable, one line each. */
export class EnvValidationError extends JustUsError<typeof SHARED_ERROR_CODES.ENV_INVALID> {
  readonly issues: readonly EnvIssue[];

  constructor(issues: readonly EnvIssue[]) {
    super({
      code: SHARED_ERROR_CODES.ENV_INVALID,
      message: formatEnvIssues(issues),
      context: { variables: issues.map((issue) => issue.variable) },
    });
    this.issues = Object.freeze(issues.map((issue) => Object.freeze({ ...issue })));
  }
}

const SCHEMA_VARIABLE_ORDER: readonly string[] = Object.keys(envSchema.shape);

function schemaOrderOf(variable: string): number {
  const index = SCHEMA_VARIABLE_ORDER.indexOf(variable);
  return index === -1 ? SCHEMA_VARIABLE_ORDER.length : index;
}

function describeProblem(rawValue: string | undefined, zodMessage: string): string {
  if (rawValue === undefined) {
    return MISSING_ENV_PROBLEM;
  }
  if (rawValue.trim() === '') {
    return EMPTY_ENV_PROBLEM;
  }
  return zodMessage;
}

function toEnvIssues(
  issues: readonly z.core.$ZodIssue[],
  source: Readonly<Record<string, string | undefined>>,
): readonly EnvIssue[] {
  const firstIssueByVariable = new Map<string, EnvIssue>();
  for (const issue of issues) {
    const [firstSegment] = issue.path;
    const variable = firstSegment === undefined ? ENVIRONMENT_ROOT_NAME : String(firstSegment);
    if (!firstIssueByVariable.has(variable)) {
      firstIssueByVariable.set(variable, {
        variable,
        problem: describeProblem(source[variable], issue.message),
      });
    }
  }
  return [...firstIssueByVariable.values()].sort(
    (left, right) => schemaOrderOf(left.variable) - schemaOrderOf(right.variable),
  );
}

/**
 * Parses `process.env` (or an injected source) once at startup. Throws {@link EnvValidationError}
 * naming every missing or invalid variable; never returns a partial Env. Unknown variables are
 * ignored. The result is frozen.
 */
export function loadEnv(source: Readonly<Record<string, string | undefined>> = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (parsed.success) {
    return Object.freeze(parsed.data);
  }
  throw new EnvValidationError(toEnvIssues(parsed.error.issues, source));
}
