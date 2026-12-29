/**
 * Independent acceptance and adversarial checks for the methodology page (M2-03): every factual claim
 * in the copy against deploy files, LICENSE, the lookup log vocabulary and the built site; copy
 * quality (neutrality, sentence limits, spacing); footer, sitemap, weight and cookie facts.
 * Built-site checks read dist/client and are skipped when `just web-build` has not run.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { LOOKUP_LOG_KEYS } from '@/server/lookup/lookup-log';
import { listLinks, toPlainText } from '@/server/methodology/methodology-content';
import { LOOKUP_LOG_DISCLOSURE, methodologySections } from '@/server/methodology/methodology-copy';
import { STRICT_JUDGEMENT_WORDS } from '@/testing/plain-language';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIST = join(REPO_ROOT, 'packages/web/dist/client');
const builtAvailable = existsSync(join(DIST, 'methodology/index.html'));
const read = (path: string): string => readFileSync(join(REPO_ROOT, path), 'utf8');
const METHODOLOGY_SECTIONS = methodologySections(true);
const planText = toPlainText(METHODOLOGY_SECTIONS);

const ABBREVIATIONS = ['U.S.', 'e.g.', 'i.e.', 'vs.'];
/** Splits on . ! ? followed by space and a capital or quote, protecting abbreviations and decimals. */
function splitSentences(text: string): readonly string[] {
  let protectedText = text;
  ABBREVIATIONS.forEach((abbreviation, index) => {
    protectedText = protectedText.split(abbreviation).join(`\uE000${index}\uE000`);
  });
  protectedText = protectedText.replace(/(\d)\.(\d)/g, '$1\uE001$2');
  return protectedText
    .split(/(?<=[.!?]["”')]?)\s+(?=["“'(]?[A-Z0-9])|\n/)
    .map((sentence) =>
      sentence
        .replace(/\uE001/g, '.')
        .replace(/\uE000(\d)\uE000/g, (_m, index: string) => ABBREVIATIONS[Number(index)] ?? ''),
    )
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}
const wordCount = (sentence: string): number => sentence.split(/\s+/).filter(Boolean).length;

describe('splitter self-check', () => {
  it('does not split on U.S., e.g., decimals or inside quotes', () => {
    const parts = splitSentences('The U.S. Senate (e.g. the 2.5 rule) said "Yes." Next one here.');
    expect(parts).toEqual(['The U.S. Senate (e.g. the 2.5 rule) said "Yes."', 'Next one here.']);
  });
});

describe('copy quality', () => {
  const sentences = splitSentences(planText);
  it('no sentence over 25 words', () => {
    const tooLong = sentences.filter((sentence) => wordCount(sentence) > 25);
    expect(tooLong).toEqual([]);
  });
  it('average sentence length is at most 16 words', () => {
    const average = sentences.reduce((sum, s) => sum + wordCount(s), 0) / sentences.length;
    expect(average).toBeLessThanOrEqual(16);
  });
  it('is neutral: no evaluative words', () => {
    expect(planText.match(STRICT_JUDGEMENT_WORDS)).toBeNull();
  });
  it('every link is https, a site path or a mailto address, with non-empty text and no bare "click here"', () => {
    for (const { text, href } of listLinks(METHODOLOGY_SECTIONS)) {
      expect(href).toMatch(/^(https:\/\/[a-z0-9.-]+\/|\/|mailto:[^@\s]+@[a-z0-9.-]+$)/);
      expect(text.trim().length).toBeGreaterThan(3);
      expect(text).not.toMatch(/^(click here|here|link|read more)$/i);
    }
  });
});

describe('claims against the repository', () => {
  it('licence sentence matches LICENSE (AGPL v3) and the linked licence is version 3', () => {
    expect(read('LICENSE')).toMatch(/GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/);
    expect(planText).toContain('GNU Affero General Public License, version 3');
    expect(listLinks(METHODOLOGY_SECTIONS).map((l) => l.href)).toContain(
      'https://www.gnu.org/licenses/agpl-3.0.html',
    );
  });
  it('says where the code is, and nowhere that it is unpublished (M2-34)', () => {
    expect(planText).toContain('The code is at https://github.com/IamFlowZ/just_us.');
    expect(planText).not.toMatch(/not published|once it is published|link will appear/i);
  });
  it('cadence: federal hourly, Indiana daily, full rescan weekly, rebuild daily floor', () => {
    expect(read('deploy/systemd/just-us-ingest-federal.timer')).toMatch(
      /OnCalendar=\*-\*-\* \*:\d\d/,
    );
    expect(read('deploy/systemd/just-us-ingest-indiana.timer')).toMatch(
      /OnCalendar=\*-\*-\* \d\d:\d\d/,
    );
    expect(read('deploy/systemd/just-us-ingest-indiana-full.timer')).toMatch(/OnCalendar=Sun /);
    expect(read('deploy/systemd/just-us-site-release.timer')).toMatch(
      /OnCalendar=\*-\*-\* \d\d:\d\d/,
    );
    for (const unit of ['federal', 'indiana', 'indiana-full']) {
      expect(read(`deploy/systemd/just-us-ingest-${unit}.service`)).toContain(
        'OnSuccess=just-us-site-release.service',
      );
    }
    expect(planText).toContain('about once an hour');
    expect(planText).toContain('once a day');
    expect(planText).toContain('once a week');
  });
  it('the access log deletes the whole request, and is written only under /var/log/caddy', () => {
    const caddyfile = read('deploy/caddy/Caddyfile').replace(/^\s*#.*$/gm, '');
    for (const field of ['remote_ip', 'client_ip', 'uri', 'headers']) {
      expect(caddyfile).toContain(`request>${field} delete`); // Caddy's own log, unchanged
    }
    const siteBlock = caddyfile.slice(caddyfile.indexOf('{$SITE_ADDRESS'));
    const logBlocks = [...siteBlock.matchAll(/^\tlog\b[^\n]*\{\n([\s\S]*?)^\t\}/gm)];
    expect(logBlocks).toHaveLength(1);
    const block = logBlocks[0]?.[1] ?? '';
    const deleted = [...block.matchAll(/^\s*(\S+) delete$/gm)].map((match) => match[1]);
    expect(deleted.toSorted()).toEqual(['bytes_read', 'request', 'resp_headers', 'user_id']);
    const outputs = [...siteBlock.matchAll(/^\s*output\s+(.+?)\s*\{?$/gm)].map((match) => match[1]);
    expect(outputs).toEqual(['file {$ACCESS_LOG_FILE:/var/log/caddy/access.log}']);
    const appended = [...siteBlock.matchAll(/^\s*log_append\s+(?:@\w+\s+)?(\w+) (\S+)$/gm)];
    expect(appended.map((match) => `${match[1]}=${match[2]}`)).toEqual([
      'page_type={page_type}',
      'page_path={page_path}',
      'method={method_class}',
      'referrer_host={referrer_host}',
    ]);
  });
  it('the lookup form posts and the island never contacts the Census', () => {
    const vue = read('packages/web/src/components/lookup/lookup-form.vue');
    expect(vue).toMatch(/method="post"/);
    expect(vue).not.toMatch(/fetch\(|XMLHttpRequest|census|geocod/i);
    expect(read('packages/web/src/components/lookup/lookup-form-validation.ts')).not.toMatch(
      /fetch\(/,
    );
  });
  it('the lookup log vocabulary has no address-shaped key', () => {
    for (const key of LOOKUP_LOG_KEYS) {
      expect(key).not.toMatch(/address|zip|ip$|coordinate|latitude|longitude|user/i);
    }
  });
  it('the privacy copy names what the lookup log records, for every LOOKUP_LOG_KEYS entry (was DEFECT D1)', () => {
    const privacy = toPlainText(METHODOLOGY_SECTIONS.filter((section) => section.id === 'privacy'));
    for (const key of LOOKUP_LOG_KEYS) {
      expect(privacy, key).toContain(LOOKUP_LOG_DISCLOSURE[key]);
    }
    expect(LOOKUP_LOG_KEYS).toContain('districtCodes');
    expect(privacy).toContain('which districts the lookup found');
    expect(privacy).not.toMatch(/only while we build|then they are gone/i);
  });
});

describe('the email digest claims against the repository (M4-01 §7.3)', () => {
  const digest = toPlainText(METHODOLOGY_SECTIONS.filter(({ id }) => id === 'email-digest'));
  const DAYS_PER_WEEK = 7;

  it('backups that hold subscribers are gone about ten weeks after a deletion', () => {
    const stack = read('deploy/aws/staging-stack.yaml');
    const expirationOf = (prefix: string): number =>
      Number(
        new RegExp(`Prefix: dumps/${prefix}/\\s+ExpirationInDays: (\\d+)`).exec(stack)?.[1] ??
          'NaN',
      );
    const oldVersionDays = Number(/NoncurrentDays: (\d+)/.exec(stack)?.[1] ?? 'NaN');
    for (const prefix of ['daily', 'predeploy']) {
      const weeks = (expirationOf(prefix) + oldVersionDays) / DAYS_PER_WEEK;
      expect(weeks, prefix).toBeGreaterThan(8);
      expect(weeks, prefix).toBeLessThanOrEqual(10);
    }
    expect(digest).toContain('Copies in our backups are gone about ten weeks after that.');
  });

  it('the monthly dump, kept for longer, leaves out the four subscriber tables', () => {
    expect(read('deploy/bin/just-us-dump')).toContain(
      '--set dump_without_rows_of "subscribers subscriber_districts magic_link_tokens sends"',
    );
  });

  it('unconfirmed addresses are deleted by a timer, about a week after the request', () => {
    expect(read('deploy/systemd/just-us-subscribers.service')).toContain('subscriber-purge');
    expect(read('deploy/systemd/just-us-subscribers.timer')).toMatch(/OnCalendar=/);
    expect(digest).toContain('we delete your email address about a week later');
  });
});

describe.skipIf(!builtAvailable)('built site', () => {
  const pages = (directory = DIST): readonly string[] =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return pages(path);
      return entry.name.endsWith('.html') ? [path] : [];
    });
  const methodologyHtml = builtAvailable
    ? readFileSync(join(DIST, 'methodology/index.html'), 'utf8')
    : '';

  it('footer links /methodology on every page type (home, 404, lookup, legislators, bills, votes, methodology)', () => {
    const all = pages();
    expect(all.length).toBeGreaterThan(6);
    const missing = all.filter(
      (path) =>
        !/<footer[\s\S]*<a href="\/methodology">Read how this site works<\/a>[\s\S]*<\/footer>/.test(
          readFileSync(path, 'utf8'),
        ),
    );
    expect(missing).toEqual([]);
  });
  it('sitemap lists /methodology', () => {
    expect(readFileSync(join(DIST, 'sitemap-pages.xml'), 'utf8')).toMatch(
      /<loc>[^<]*\/methodology<\/loc>/,
    );
  });
  it('the page has zero script elements and no inline handlers', () => {
    expect(methodologyHtml).not.toMatch(/<script/i);
    expect(methodologyHtml).not.toMatch(/\son[a-z]+=/i);
  });
  it('document plus stylesheet under 60 KiB gzip', () => {
    const css = [...methodologyHtml.matchAll(/href="(\/_astro\/[^"]+\.css)"/g)].map((m) =>
      readFileSync(join(DIST, m[1] ?? ''), 'utf8'),
    );
    const bytes = gzipSync(methodologyHtml + css.join(''), { level: 9 }).length;
    expect(bytes).toBeLessThan(60 * 1024);
  });
  it('no cookie is set or read anywhere in the built output (outside the copy sentence)', () => {
    for (const path of pages()) {
      const html = readFileSync(path, 'utf8').replace(/The site uses no cookies/g, '');
      expect(html, path).not.toMatch(/document\.cookie|set-cookie/i);
    }
    const assets = readdirSync(join(DIST, '_astro')).filter((name) => /\.(js|css)$/.test(name));
    for (const name of assets) {
      expect(readFileSync(join(DIST, '_astro', name), 'utf8'), name).not.toMatch(
        /document\.cookie/,
      );
    }
  });
  it('no glued words in the compressed HTML: text and marks/links are separated', () => {
    const text = methodologyHtml
      .replace(/<(?:\/)?(?:a|mark)\b[^>]*>/g, '')
      .replace(/<[^>]+>/g, ' ');
    expect(text).not.toMatch(/[a-z]{2}(?:Email|PLACEHOLDER)/);
    expect(text).not.toContain('PLACEHOLDER');
    // an inline link must not touch a letter on either side
    expect(methodologyHtml).not.toMatch(/[A-Za-z]<a [^>]*>/);
    expect(methodologyHtml).not.toMatch(/<\/a>[A-Za-z]/);
    expect(methodologyHtml).not.toMatch(/[A-Za-z]<mark/);
    expect(methodologyHtml).not.toMatch(/<\/mark>[A-Za-z]/);
  });
  it('no placeholder mark is left now that the facts are filled (2026-12-21)', () => {
    expect(methodologyHtml).not.toMatch(/<mark\b/);
    expect(methodologyHtml).not.toContain('data-placeholder');
    expect(methodologyHtml).not.toContain('PLACEHOLDER:');
  });
});
