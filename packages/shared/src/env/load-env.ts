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

/** Thrown by {@link loadEnv} and {@link loadEnvironment}. `issues` and the message name every bad variable, one line each. */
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

function schemaOrderOf(variableOrder: readonly string[], variable: string): number {
  const index = variableOrder.indexOf(variable);
  return index === -1 ? variableOrder.length : index;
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
  variableOrder: readonly string[],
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
    (left, right) =>
      schemaOrderOf(variableOrder, left.variable) - schemaOrderOf(variableOrder, right.variable),
  );
}

/**
 * Parses `process.env` (or an injected source) once at startup. Throws {@link EnvValidationError}
 * naming every missing or invalid variable; never returns a partial Env. Unknown variables are
 * ignored. The result is frozen.
 */
export function loadEnv(source: Readonly<Record<string, string | undefined>> = process.env): Env {
  return loadEnvironment(envSchema, source);
}

/**
 * Parses `source` (default `process.env`) with any object schema, for processes that read their
 * own set of variables (the web build reads WEB_DATABASE_URL and never the owner's DATABASE_URL).
 * Throws {@link EnvValidationError} naming every missing or invalid variable, ordered as in the
 * schema; never includes a value. The result is frozen.
 */
export function loadEnvironment<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
  source: Readonly<Record<string, string | undefined>> = process.env,
): Readonly<z.output<z.ZodObject<Shape>>> {
  const parsed = schema.safeParse(source);
  if (parsed.success) {
    return Object.freeze(parsed.data);
  }
  throw new EnvValidationError(toEnvIssues(parsed.error.issues, source, Object.keys(schema.shape)));
}
