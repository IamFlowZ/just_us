/**
 * Acceptance tests for the input limits the cascade relies on, derived from the card's privacy rule
 * (the Census Geocoder is the only place an address is sent) and design §3.6: an empty or
 * over-long address is turned away before ANY request, so no resident text reaches the Census, and
 * therefore neither the 2020 list nor the point request can ever carry an invalid input. Runs the
 * whole CLI entry in process with the global fetch replaced by a spy that fails the test if called.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runLookupCli } from '../cli.js';
import { parseLookupArguments } from './lookup-arguments.js';
import { LOOKUP_EXIT_CODES } from './lookup-exit-codes.js';

const REJECTED_INPUTS: ReadonlyArray<readonly [string, ReadonlyArray<string>, string]> = [
  ['spaces only', ['   '], 'The address is empty'],
  ['an empty word', [''], 'The address is empty'],
  ['tabs and newlines only', [' \t\n \r\n '], 'The address is empty'],
  ['non-breaking and em spaces only', ['   '], 'The address is empty'],
  ['several blank words', ['', ' ', '   '], 'The address is empty'],
  ['101 characters', ['a'.repeat(101)], 'longer than 100 characters'],
  ['101 characters once spaces collapse', [`${'ab '.repeat(33)}ab`], 'longer than 100 characters'],
  ['a very long address', ['x'.repeat(5_000)], 'longer than 100 characters'],
];

describe('an empty or over-long address is rejected before any request (so before any copy reaches the Census)', () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let stderrWrites: string[];
  let stdoutWrites: string[];

  beforeEach(() => {
    fetchSpy = vi.fn(() => Promise.reject(new Error('network is off in this test')));
    vi.stubGlobal('fetch', fetchSpy);
    stderrWrites = [];
    stdoutWrites = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
      stderrWrites.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
      stdoutWrites.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(REJECTED_INPUTS)(
    '%s exits 2 with a fixed message, sends nothing, and never echoes the input',
    async (_name, words, message) => {
      const code = await runLookupCli(words);
      expect(code).toBe(LOOKUP_EXIT_CODES.usage);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(stdoutWrites.join('')).toBe('');
      const stderr = stderrWrites.join('');
      expect(stderr).toContain(message);
      const typed = words.join(' ').trim();
      if (typed.length > 0) {
        expect(stderr).not.toContain(typed.slice(0, 20));
      }
    },
  );

  it.each(REJECTED_INPUTS)('%s is also refused by the argument parser itself', (_name, words) => {
    const parsed = parseLookupArguments(words);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.kind).toBe('invalid-address');
    }
  });

  it('accepts exactly 100 characters after trimming and collapsing, and 101 is the first refusal', () => {
    const hundred = 'c'.repeat(100);
    expect(parseLookupArguments([`  ${hundred}  `]).ok).toBe(true);
    expect(parseLookupArguments([`${'c '.repeat(49)}cc`]).ok).toBe(true);
    expect(parseLookupArguments([`${hundred}c`]).ok).toBe(false);
  });

  it('the --json flag does not change the rejection: still exit 2, still nothing sent, nothing on stdout', async () => {
    const code = await runLookupCli(['--json', '   ']);
    expect(code).toBe(LOOKUP_EXIT_CODES.usage);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(stdoutWrites.join('')).toBe('');
  });
});
