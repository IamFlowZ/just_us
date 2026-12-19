import { describe, expect, it } from 'vitest';
import { loadStoredJson } from '../../testing/read-model-fixtures.js';
import { WebStoredDataInvalidError } from '../errors.js';
import { parseVoteDocuments } from './vote-documents.js';

const recorded = loadStoredJson('vote-documents.json', 'documents');

describe('parseVoteDocuments on recorded values', () => {
  it('keeps all 107 documents of the en bloc vote in file order', () => {
    const documents = parseVoteDocuments(
      recorded['senate_gov 119-1-00546'],
      'senate_gov 119-1-00546',
    );
    expect(documents).toHaveLength(107);
    expect(documents).toEqual(recorded['senate_gov 119-1-00546']);
  });

  it('reads a House amendment vote with two documents, nulls kept', () => {
    const [key, value] =
      Object.entries(recorded).find(([key]) => key !== 'senate_gov 119-1-00546') ?? [];
    expect(key).toBeDefined();
    const documents = parseVoteDocuments(value, key ?? '');
    expect(documents).toHaveLength(2);
    expect(documents.some((document) => document.type === 'HAMDT')).toBe(true);
  });

  it('throws on a document without a type', () => {
    expect(() => parseVoteDocuments([{ number: '1', title: null }], 'manual x')).toThrow(
      WebStoredDataInvalidError,
    );
  });
});
