import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  BODY_PREVIEW_MAX_CHARACTERS,
  contentTypeIncludes,
  createBodyPreview,
  decodeUtf8,
  looksLikeHtmlDocument,
  looksLikeMarkup,
  sha256Hex,
} from './response-body.js';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('createBodyPreview', () => {
  it('collapses whitespace and control characters (the Open States 403 body)', () => {
    const body =
      '{"detail":"Must provide API Key as ?apikey or X-API-KEY.\n\tLogin and visit https://openstates.org/account/profile/ for your API key."}';
    expect(createBodyPreview(encode(body))).toBe(
      '{"detail":"Must provide API Key as ?apikey or X-API-KEY. Login and visit https://openstates.org/account/profile/ for your API key."}',
    );
  });

  it('scrubs street addresses, including one that straddles the cut', () => {
    const echo =
      '{"result":{"input":{"address":{"address":"200 W Washington St, Indianapolis, IN 46204"}}}}';
    expect(createBodyPreview(encode(echo))).not.toContain('Washington');
    const straddling = `${'x'.repeat(180)} 200 W Washington St, Indianapolis, IN 46204`;
    const preview = createBodyPreview(encode(straddling));
    expect(preview).not.toMatch(/200 W|Washin/);
    expect(preview.length).toBeLessThanOrEqual(BODY_PREVIEW_MAX_CHARACTERS);
  });

  it('cuts to at most 200 characters ending in an ellipsis', () => {
    const preview = createBodyPreview(encode('a'.repeat(1_000)));
    expect(preview).toHaveLength(BODY_PREVIEW_MAX_CHARACTERS);
    expect(preview.endsWith('…')).toBe(true);
    expect(createBodyPreview(encode('short'))).toBe('short');
    expect(createBodyPreview(new Uint8Array())).toBe('');
  });

  it('turns binary into printable text without throwing', () => {
    const zipHeader = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff, 0xfe, 0x00]);
    expect(createBodyPreview(zipHeader)).toBe('PK');
  });
});

describe('body helpers', () => {
  it('hashes bytes as hex sha256', () => {
    const bytes = encode('{"members":[]}');
    expect(sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('decodes UTF-8 leniently and drops a BOM', () => {
    expect(decodeUtf8(encode('﻿{"a":1}'))).toBe('{"a":1}');
    expect(decodeUtf8(new Uint8Array([0x61, 0xff, 0x62]))).toBe('a�b');
  });

  it('sniffs markup and HTML documents', () => {
    expect(looksLikeMarkup('  \n<?xml version="1.0"?><api-root/>')).toBe(true);
    expect(looksLikeMarkup('{"a":1}')).toBe(false);
    expect(looksLikeHtmlDocument('<!DOCTYPE html>\n<html lang="en">')).toBe(true);
    expect(looksLikeHtmlDocument('\n  <html><body></body></html>')).toBe(true);
    expect(looksLikeHtmlDocument('<?xml version="1.0"?><roll_call_vote/>')).toBe(false);
    expect(looksLikeHtmlDocument('<htmlish/>')).toBe(false);
  });

  it('matches content-type tokens case-insensitively', () => {
    expect(contentTypeIncludes('text/HTML; charset=UTF-8', 'html')).toBe(true);
    expect(contentTypeIncludes('application/json', 'xml')).toBe(false);
    expect(contentTypeIncludes(null, 'html')).toBe(false);
  });
});
