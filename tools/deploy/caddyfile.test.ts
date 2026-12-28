import { describe, expect, it } from 'vitest';
import { readRepositoryFile } from './deploy-files.js';

const caddyfile = readRepositoryFile('deploy/caddy/Caddyfile');
const withoutComments = caddyfile
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

describe('Caddyfile invariants (M2-10 §7.3)', () => {
  it('trusts no proxy: incoming X-Forwarded-For is replaced by the TCP peer', () => {
    expect(withoutComments).not.toMatch(/trusted_proxies/);
  });

  it('the access log deletes the whole request, and is written only under /var/log/caddy', () => {
    for (const field of ['remote_ip', 'remote_port', 'client_ip', 'headers', 'uri']) {
      expect(withoutComments).toContain(`request>${field} delete`); // Caddy's own log, unchanged
    }
    const siteBlock = withoutComments.slice(withoutComments.indexOf('{$SITE_ADDRESS'));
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
    expect(withoutComments).toMatch(/^\s*exclude http\.stdlib http\.log\.access$/m);
  });

  it('classifies from the original path and drops our own hosts as referrers, apex and www (M2-25, M2-30)', () => {
    expect(withoutComments).toContain('map {http.request.orig_uri.path} {page_type} {page_path} {');
    const referrerMap = withoutComments.slice(withoutComments.indexOf('map {header.Referer}'));
    const ownHost = referrerMap.indexOf(String.raw`(?:www\.)?\Q{$SITE_ADDRESS:localhost}\E`);
    expect(ownHost).toBeGreaterThan(-1);
    // Caddy takes the first match, so our own host must come before the general pattern.
    expect(ownHost).toBeLessThan(referrerMap.indexOf('[a-z0-9-]{1,40}'));
  });

  it('ACCESS_LOG_FILE is a caddy validate override only: no env file, unit or compose file sets it', () => {
    for (const path of [
      'deploy/inputs.env',
      'deploy/env/host.env.example',
      'deploy/env/jobs.env.example',
      'deploy/env/web.env.example',
      'deploy/systemd/caddy-just-us.conf',
      'deploy/compose.yml',
      'deploy/compose.staging.yml',
      'deploy/compose.local.yml',
    ]) {
      expect(readRepositoryFile(path), path).not.toContain('ACCESS_LOG_FILE');
    }
  });

  it('reverse_proxy appears only inside the on-demand pages and the Postmark webhook handles', () => {
    const proxiedHandles = [
      ...withoutComments.matchAll(/handle ([^\s{]+) \{\s*reverse_proxy /g),
    ].map((match) => match[1]);
    expect(proxiedHandles).toEqual(['@onDemandPages', '@postmarkWebhook']);
    expect([...withoutComments.matchAll(/reverse_proxy/g)]).toHaveLength(proxiedHandles.length);
    expect(withoutComments).toContain(
      '@onDemandPages path /lookup/results /subscribe /subscribe/confirm/* /unsubscribe/*',
    );
  });

  it('redirects a query on the results route with 303 before it can reach Node', () => {
    expect(withoutComments).toMatch(
      /@resultsWithQuery \{\s*path \/lookup\/results\s*expression `\{query\} != ""`\s*\}/,
    );
    expect(withoutComments).toContain('redir @resultsWithQuery /lookup 303');
    expect(withoutComments.indexOf('redir @resultsWithQuery')).toBeLessThan(
      withoutComments.indexOf('handle @onDemandPages'),
    );
  });

  it('serves static pages from the current release with try_files for directory-format pages', () => {
    expect(withoutComments).toContain('root * {$SITE_DIR:/srv/just-us/site}/current/client');
    expect(withoutComments).toContain('try_files {path} {path}/index.html');
    expect(withoutComments).toContain('@trailingSlash path_regexp trailing ^(/[^\\\\?#\\s]+)/$');
    expect(withoutComments).toContain('@oddTrailingSlash path_regexp ^/.*[?#\\s].*/$');
    expect(withoutComments).toContain('redir @oddTrailingSlash https://{hostport}/ 308');
    expect(withoutComments).toContain('redir @trailingSlash https://{hostport}{re.trailing.1} 308');
  });

  it('sets the security headers and drops Server', () => {
    for (const header of [
      'Strict-Transport-Security',
      'X-Content-Type-Options nosniff',
      'Referrer-Policy same-origin',
      'X-Frame-Options DENY',
      "+Content-Security-Policy \"frame-ancestors 'none'",
      'Permissions-Policy',
      'Cross-Origin-Opener-Policy same-origin',
      '-Server',
    ]) {
      expect(withoutComments).toContain(header);
    }
    expect(withoutComments).toContain('header @staging X-Robots-Tag "noindex, nofollow"');
  });

  it('sets Referrer-Policy once, to same-origin: the lookup POST keeps its Origin, other sites get no referrer (M2-30)', () => {
    // no-referrer makes browsers send `Origin: null` on our own form POST; any policy looser than
    // same-origin would send this site's origin or page URLs to other sites.
    expect(withoutComments.match(/Referrer-Policy.*/g)).toEqual(['Referrer-Policy same-origin']);
  });

  it('imports the security headers in the site block and in every error handler (M2-30)', () => {
    // The site block's own (deferred) copy never reaches an error response.
    expect(withoutComments).toMatch(/^\(security_headers\) \{\s*header \{/m);
    const errorHandlers = withoutComments.match(/handle_errors[^{]*\{/g) ?? [];
    const importing = withoutComments.match(/handle_errors[^{]*\{\s*import security_headers\n/g);
    expect(errorHandlers).toHaveLength(3);
    expect(importing).toHaveLength(errorHandlers.length);
    expect(withoutComments.match(/import security_headers/g)).toHaveLength(
      errorHandlers.length + 1,
    );
  });

  it('decides the staging noindex header at adapt time, and reads no runtime {env.*} placeholder (M2-24)', () => {
    // {env.*} resolves in Caddy's main process, which on the box may never have had host.env.
    expect(withoutComments).toContain(
      '@staging expression `"{$JUST_US_ENVIRONMENT}" == "staging"`',
    );
    expect(withoutComments).not.toContain('{env.');
  });

  it('answers TRACE and TRACK with 405, and has no global email directive', () => {
    expect(withoutComments).toContain('@badMethods method TRACE TRACK');
    expect(withoutComments).toContain('error @badMethods 405');
    expect(withoutComments).toContain('order error before redir');
    expect(withoutComments).not.toMatch(/^\s*email\b/m);
  });

  it('redirects www to the apex (M2-22): an optional second address, matched first, query dropped', () => {
    expect(withoutComments).toContain('{$SITE_ADDRESS:localhost} {$WWW_SITE_ADDRESS} {');
    expect(withoutComments).toContain('@wwwHost host www.{$SITE_ADDRESS:localhost}');
    expect(withoutComments).toMatch(
      /@wwwOddPath \{\s*host www\.\{\$SITE_ADDRESS:localhost\}\s*path_regexp \[\?#\\s\]\s*\}/,
    );
    const wwwRedirect = 'redir @wwwOddPath https://{$SITE_ADDRESS:localhost}/ 308';
    expect(withoutComments).toContain(wwwRedirect);
    expect(withoutComments.indexOf(wwwRedirect)).toBeLessThan(
      withoutComments.indexOf('redir @wwwHost https://{$SITE_ADDRESS:localhost}{path} 308'),
    );
    const firstRedirect = withoutComments.search(/^\s*redir /m);
    expect(withoutComments.indexOf(wwwRedirect)).toBe(
      withoutComments.indexOf('redir', firstRedirect),
    );
  });

  it('falls back to tls internal until an ACME e-mail exists', () => {
    expect(withoutComments).toContain('tls {$CADDY_TLS:internal}');
  });
});
