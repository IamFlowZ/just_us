/** M2-26 AC 3 (tester): nothing that could send mail was added, and digests are kept 400 days. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPOSITORY_ROOT } from './deploy-files.js';

const deployFiles = readdirSync(join(REPOSITORY_ROOT, 'deploy'), {
  recursive: true,
  withFileTypes: true,
})
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));

describe('the operator digest is pulled, not mailed', () => {
  it.each([
    ['an SES or SNS action', /\b(?:ses|sns):[A-Z*]/],
    ['a mail command', /aws (?:ses|sesv2|sns)\b|\bsendmail\b/],
    ['a recipient or sender setting', /DIGEST_(?:TO|FROM)/],
    ['DKIM', /dkim/i],
  ])('deploy/ holds no %s', (_name, pattern) => {
    expect(deployFiles.length).toBeGreaterThan(20);
    expect(deployFiles.filter((file) => pattern.test(readFileSync(file, 'utf8')))).toEqual([]);
  });

  it('expires nothing under digests/ before 400 days', () => {
    const template = readFileSync(join(REPOSITORY_ROOT, 'deploy/aws/staging-stack.yaml'), 'utf8');
    const rules = template
      .slice(template.indexOf('LifecycleConfiguration:'), template.indexOf('InstanceRole:'))
      .split(/^ {10}- Id: /m)
      .slice(1);
    const reaching = rules.filter((rule) => {
      const prefix = /^ +Prefix: (\S+)/m.exec(rule)?.[1];
      return /^ +ExpirationInDays:/m.test(rule) && 'digests/'.startsWith(prefix ?? '');
    });
    expect(reaching.map((rule) => /ExpirationInDays: (\d+)/.exec(rule)?.[1])).toEqual(['400']);
  });
});
