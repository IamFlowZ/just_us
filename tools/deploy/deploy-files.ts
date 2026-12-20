/**
 * Read helpers for the deploy-file tests (M2-10 §8.2). Paths are relative to the repository root.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse, type Tags } from 'yaml';

export const REPOSITORY_ROOT = fileURLToPath(new URL('../..', import.meta.url));

export function readRepositoryFile(relativePath: string): string {
  return readFileSync(join(REPOSITORY_ROOT, relativePath), 'utf8');
}

export function listRepositoryDirectory(relativePath: string): readonly string[] {
  return readdirSync(join(REPOSITORY_ROOT, relativePath)).sort();
}

export function isExecutable(relativePath: string): boolean {
  return (statSync(join(REPOSITORY_ROOT, relativePath)).mode & 0o111) !== 0;
}

export function parseYamlFile(relativePath: string): unknown {
  return parse(readRepositoryFile(relativePath));
}

/** CloudFormation short-form tags, kept as `{ '!Tag': value }` so tests can inspect them. */
const CLOUDFORMATION_TAG_NAMES = [
  'Ref',
  'Sub',
  'GetAtt',
  'If',
  'Equals',
  'Not',
  'And',
  'Or',
  'Condition',
  'Join',
  'Base64',
  'Select',
  'Split',
] as const;

const cloudFormationTags: Tags = CLOUDFORMATION_TAG_NAMES.flatMap((name) => [
  {
    tag: `!${name}`,
    collection: 'seq' as const,
    resolve: (value: unknown) => ({ [`!${name}`]: (value as { toJSON(): unknown }).toJSON() }),
  },
  {
    tag: `!${name}`,
    collection: 'map' as const,
    resolve: (value: unknown) => ({ [`!${name}`]: (value as { toJSON(): unknown }).toJSON() }),
  },
  { tag: `!${name}`, resolve: (value: string) => ({ [`!${name}`]: value }) },
]);

export function parseCloudFormationFile(relativePath: string): unknown {
  return parse(readRepositoryFile(relativePath), { customTags: cloudFormationTags });
}

/** A systemd unit file as section → key → values (keys may repeat). */
export type UnitFile = ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;

export function parseUnitFile(text: string): UnitFile {
  const sections = new Map<string, Map<string, string[]>>();
  let current: Map<string, string[]> | undefined;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) {
      continue;
    }
    const section = /^\[(.+)\]$/.exec(line);
    if (section?.[1] !== undefined) {
      current = new Map();
      sections.set(section[1], current);
      continue;
    }
    const separator = line.indexOf('=');
    if (current === undefined || separator < 1) {
      throw new Error(`unparsable unit line: ${line}`);
    }
    const key = line.slice(0, separator);
    const values = current.get(key) ?? [];
    values.push(line.slice(separator + 1));
    current.set(key, values);
  }
  return sections;
}

export function unitValues(unit: UnitFile, section: string, key: string): readonly string[] {
  return unit.get(section)?.get(key) ?? [];
}

/** A compose/systemd `${...}` reference, built so the literal is not mistaken for a JS template. */
export function variableReference(body: string): string {
  return `$${'{'}${body}}`;
}
