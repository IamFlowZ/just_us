/**
 * Operational events (M1-12 AC8): something a human must notice although the process carried on,
 * or stopped cleanly. Pure: validation, address scrubbing and freezing. Emitting is the hook's job
 * (operational-event-hook.ts); delivery is the sinks' (operational-event-sinks.ts).
 */
import {
  MAX_REDACTION_DEPTH,
  redactLogRecord,
  scrubStreetAddresses,
} from '../logging/redaction.js';

/**
 * How urgently a human must look. 'warning': within days (an expired hold, a refusal that heals
 * itself once the source does). 'critical': now (a step could not run).
 */
export const OPERATIONAL_EVENT_SEVERITIES = ['warning', 'critical'] as const;
/** One of {@link OPERATIONAL_EVENT_SEVERITIES}. */
export type OperationalEventSeverity = (typeof OPERATIONAL_EVENT_SEVERITIES)[number];

/** Kinds are kebab-case and emitter-defined ('menu-lost-votes', 'watermark-hold-expired'); alert rules key on them. */
export const OPERATIONAL_EVENT_KIND_PATTERN: RegExp = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** What an emitter supplies. Log-safe by contract, like JustUsError context: never addresses, keys or user input. */
export interface OperationalEventInput {
  readonly kind: string;
  readonly severity: OperationalEventSeverity;
  /** The external system concerned: 'senate.gov', 'openstates', 'congress.gov'. */
  readonly source: string;
  /** What the event is about: 'menu 119-2', '119-2-00244', 'ocd-bill/…'. */
  readonly subject: string;
  /** One line for a human: what happened and what to do about it. */
  readonly summary: string;
  /** Plain, log-safe data: scope, reason, counts, ISO instants. */
  readonly context?: Readonly<Record<string, unknown>> | undefined;
}

/** Something a human must notice although the process carried on, or stopped cleanly. Deep-frozen. */
export interface OperationalEvent {
  readonly kind: string;
  readonly severity: OperationalEventSeverity;
  /** ISO-8601, from the hook's clock. */
  readonly occurredAt: string;
  readonly source: string;
  readonly subject: string;
  readonly summary: string;
  readonly context: Readonly<Record<string, unknown>>;
}

const SEVERITIES: ReadonlySet<string> = new Set(OPERATIONAL_EVENT_SEVERITIES);

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isNonEmptyText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Where `value` is not plain, log-safe data: JSON values (strings, finite numbers, booleans, null,
 * arrays and plain objects; undefined is left out when logged). A Date, an Error or a class
 * instance would lose its content in a log line, so it must be turned into data first. Deeper than
 * MAX_REDACTION_DEPTH is not inspected: redaction replaces it with a placeholder.
 */
function describeNonPlainData(value: unknown, path: string, depth: number): readonly string[] {
  if (value === undefined || value === null || depth > MAX_REDACTION_DEPTH) {
    return [];
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return [];
    case 'number':
      return Number.isFinite(value) ? [] : [`${path} must be a finite number`];
    case 'object':
      if (Array.isArray(value)) {
        return value.flatMap((item: unknown, index) =>
          describeNonPlainData(item, `${path}[${index}]`, depth + 1),
        );
      }
      if (isPlainObject(value)) {
        return Object.entries(value).flatMap(([key, item]) =>
          describeNonPlainData(item, `${path}.${key}`, depth + 1),
        );
      }
      return [`${path} must be plain data, not a ${value.constructor.name}`];
    default:
      return [`${path} must be plain data, not a ${typeof value}`];
  }
}

/** Every problem with an event, so one RangeError names them all. */
function describeEventProblems(
  input: OperationalEventInput,
  occurredAtMs: number,
): readonly string[] {
  const checks: readonly (readonly [boolean, string])[] = [
    [
      typeof input.kind === 'string' && OPERATIONAL_EVENT_KIND_PATTERN.test(input.kind),
      `kind must be kebab-case (${OPERATIONAL_EVENT_KIND_PATTERN.source}), got ${JSON.stringify(input.kind)}`,
    ],
    [
      SEVERITIES.has(input.severity),
      `severity must be one of ${OPERATIONAL_EVENT_SEVERITIES.join(', ')}, got ${JSON.stringify(input.severity)}`,
    ],
    [isNonEmptyText(input.source), 'source must be a non-empty string'],
    [isNonEmptyText(input.subject), 'subject must be a non-empty string'],
    [isNonEmptyText(input.summary), 'summary must be a non-empty string'],
    [input.context === undefined || isPlainObject(input.context), 'context must be a plain object'],
    [Number.isFinite(occurredAtMs), `occurredAt must be a finite epoch ms, got ${occurredAtMs}`],
  ];
  const fieldProblems = checks.filter(([valid]) => !valid).map(([, problem]) => problem);
  const contextProblems = isPlainObject(input.context)
    ? describeNonPlainData(input.context, 'context', 0)
    : [];
  return [...fieldProblems, ...contextProblems];
}

/** Freezes `value` and everything inside it; it is a fresh copy, so nothing the caller holds freezes. */
function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
  }
  return value;
}

/**
 * Pure. Validates the input and throws a RangeError naming every problem (kind not kebab-case,
 * unknown severity, empty source/subject/summary, context not plain data, a non-finite instant).
 * Returns a deep-frozen event: its text fields have street addresses scrubbed
 * (scrubStreetAddresses), and the context has been through redactLogRecord. That is the same
 * defence in depth as attempt histories, because events may be printed or persisted without
 * passing through the logger.
 */
export function createOperationalEvent(
  input: OperationalEventInput,
  occurredAtMs: number,
): OperationalEvent {
  const problems = describeEventProblems(input, occurredAtMs);
  if (problems.length > 0) {
    throw new RangeError(`Invalid operational event: ${problems.join('; ')}`);
  }
  const context = redactLogRecord(input.context ?? {});
  if (!isPlainObject(context)) {
    throw new Error('createOperationalEvent: redacting a plain object did not return one');
  }
  return deepFreeze({
    kind: input.kind,
    severity: input.severity,
    occurredAt: new Date(occurredAtMs).toISOString(),
    source: scrubStreetAddresses(input.source),
    subject: scrubStreetAddresses(input.subject),
    summary: scrubStreetAddresses(input.summary),
    context,
  });
}
