import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  SENATE_CVC_MEMBER_DATA_XML,
  SENATE_VOTE_119_2_00241_XML,
  SENATE_VOTE_MENU_119_2_XML,
  SENATE_VOTE_MENU_EN_BLOC_XML,
} from './testing/research-samples.js';
import { parseXml, xmlTextContent } from './xml.js';

function parsedValue(text: string, arrayPaths: readonly string[] = []): unknown {
  const result = parseXml(text, { arrayPaths });
  if (!result.ok) {
    throw new Error(`expected XML to parse: ${result.error.message}`);
  }
  return result.value;
}

const menuSchema = z.object({
  vote_summary: z.object({
    congress: z.string(),
    votes: z.object({
      vote: z.array(
        z.object({ vote_number: z.string(), question: z.unknown().optional() }).loose(),
      ),
    }),
  }),
});

describe('parseXml (AC: XML parsed into a zod-validated object)', () => {
  it('drops the declaration, keeps padded numbers as strings and validates with zod', () => {
    const value = parsedValue(SENATE_VOTE_MENU_119_2_XML, ['vote_summary.votes.vote']);
    expect(value).not.toHaveProperty('?xml');
    const menu = menuSchema.parse(value);
    expect(menu.vote_summary.congress).toBe('119');
    expect(menu.vote_summary.votes.vote.map((vote) => vote.vote_number)).toEqual([
      '00244',
      '00242',
    ]);
  });

  it('forces arrayPaths to arrays for a single child, including nested and attributed elements', () => {
    const enBloc = parsedValue(SENATE_VOTE_MENU_EN_BLOC_XML, [
      'vote_summary.votes.vote',
      'vote_summary.votes.vote.en_bloc.matter',
    ]);
    const enBlocSchema = z.object({
      vote_summary: z.object({
        votes: z.object({
          vote: z.array(
            z.object({
              en_bloc: z.object({
                matter: z.array(
                  z.object({ issue: z.string(), question: z.string(), result: z.string() }),
                ),
              }),
            }),
          ),
        }),
      }),
    });
    expect(enBlocSchema.parse(enBloc).vote_summary.votes.vote[0]?.en_bloc.matter).toEqual([
      { issue: 'PN961-1', question: 'On the Nomination', result: 'Confirmed' },
    ]);
    const cvc = parsedValue(SENATE_CVC_MEMBER_DATA_XML, ['senators.senator']);
    const cvcSchema = z.object({
      senators: z.object({
        senator: z.array(
          z.object({
            '@_lis_member_id': z.string(),
            bioguideId: z.string(),
            name: z.object({ first: z.string(), suffix: z.string() }),
            office: z.string(),
          }),
        ),
      }),
    });
    const [banks] = cvcSchema.parse(cvc).senators.senator;
    expect(banks).toEqual({
      '@_lis_member_id': 'S429',
      bioguideId: 'B001299',
      name: { first: 'Jim', suffix: '' },
      office: '303 Hart',
    });
  });

  it('leaves a single child as an object when its path is not listed', () => {
    const detail = parsedValue(SENATE_VOTE_119_2_00241_XML);
    const detailSchema = z.object({
      roll_call_vote: z.object({
        vote_number: z.string(),
        members: z.object({ member: z.object({ lis_member_id: z.string() }) }),
        count: z.object({
          yeas: z.string(),
          nays: z.string(),
          present: z.string(),
          absent: z.string(),
        }),
      }),
    });
    const vote = detailSchema.parse(detail).roll_call_vote;
    expect(vote.vote_number).toBe('241');
    expect(vote.members.member.lis_member_id).toBe('S428');
    expect(vote.count).toEqual({ yeas: '50', nays: '47', present: '', absent: '3' });
  });

  it('returns Err with line and column for HTML, JSON and empty bodies', () => {
    const html = parseXml(
      '<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>Not Available</title></head></html>',
    );
    expect(html.ok).toBe(false);
    if (!html.ok) {
      expect(html.error.line).toBe(2);
      expect(html.error.col).toBeGreaterThan(0);
      expect(html.error.message).toContain('meta');
    }
    expect(parseXml('{"json":true}')).toEqual({
      ok: false,
      error: { message: "char '{' is not expected.", line: 1, col: 1 },
    });
    expect(parseXml('')).toEqual({
      ok: false,
      error: { message: 'Start tag expected.', line: 1, col: 0 },
    });
  });
});

describe('xmlTextContent', () => {
  it('flattens mixed content: own text first, then child text', () => {
    const menu = menuSchema.parse(
      parsedValue(SENATE_VOTE_MENU_119_2_XML, ['vote_summary.votes.vote']),
    );
    const [concurrentResolution, amendment] = menu.vote_summary.votes.vote;
    expect(xmlTextContent(concurrentResolution?.question)).toBe('On the Concurrent Resolution');
    expect(amendment?.question).toEqual({ '#text': 'On the Amendment', measure: 'S.Amdt. 6776' });
    expect(xmlTextContent(amendment?.question)).toBe('On the Amendment S.Amdt. 6776');
  });

  it('skips attributes, joins arrays and returns empty text for nothing', () => {
    expect(xmlTextContent({ '@_code': 'SSAS00', '#text': 'Committee on Armed Services' })).toBe(
      'Committee on Armed Services',
    );
    expect(xmlTextContent(['a', { '#text': 'b' }, ''])).toBe('a b');
    expect(xmlTextContent(undefined)).toBe('');
    expect(xmlTextContent(null)).toBe('');
    expect(xmlTextContent(42)).toBe('42');
  });
});
