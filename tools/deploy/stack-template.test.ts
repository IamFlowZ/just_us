import { describe, expect, it } from 'vitest';
import { parseCloudFormationFile, readRepositoryFile } from './deploy-files.js';

const TEMPLATE_PATH = 'deploy/aws/staging-stack.yaml';
const templateText = readRepositoryFile(TEMPLATE_PATH);
const templateWithoutComments = templateText
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');
const template = parseCloudFormationFile(TEMPLATE_PATH) as {
  Parameters: Record<string, { Default?: unknown }>;
  Resources: Record<
    string,
    { Type: string; Condition?: string; Properties: Record<string, unknown> }
  >;
};
const resource = (name: string) => {
  const found = template.Resources[name];
  if (found === undefined) {
    throw new Error(`missing resource ${name}`);
  }
  return found;
};

describe('CloudFormation staging stack (M2-10 §7.7)', () => {
  it('grants no s3:DeleteObject anywhere', () => {
    expect(templateWithoutComments).not.toMatch(/DeleteObject/);
    expect(templateWithoutComments).not.toMatch(/s3:\*/);
  });

  it('requires IMDSv2 with hop limit 1', () => {
    expect(resource('Instance').Properties['MetadataOptions']).toEqual({
      HttpTokens: 'required',
      HttpPutResponseHopLimit: 1,
      HttpEndpoint: 'enabled',
    });
  });

  it('opens only 80 and 443; port 22 only under the AllowSsh condition', () => {
    const ingress = resource('WebSecurityGroup').Properties['SecurityGroupIngress'] as {
      FromPort: number;
    }[];
    expect([...new Set(ingress.map((rule) => rule.FromPort))].sort()).toEqual([443, 80]);
    expect(resource('SshIngress').Condition).toBe('AllowSsh');
    expect(template.Parameters['SshCidr']?.Default).toBe('');
    expect(template.Parameters['KeyPairName']?.Default).toBe('');
  });

  it('blocks all public access on the bucket', () => {
    expect(resource('Bucket').Properties['PublicAccessBlockConfiguration']).toEqual({
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    });
  });

  it('expires every prefix the scripts write, with the approved ages', () => {
    const rules = (
      resource('Bucket').Properties['LifecycleConfiguration'] as {
        Rules: { Prefix?: string; ExpirationInDays?: number }[];
      }
    ).Rules;
    const ages = Object.fromEntries(
      rules.filter((rule) => rule.Prefix).map((rule) => [rule.Prefix, rule.ExpirationInDays]),
    );
    expect(ages).toEqual({
      'dumps/daily/': 35,
      'dumps/predeploy/': 35,
      'dumps/monthly/': 400,
      'digests/': 400,
      'seed/': 30,
      'source/': 90,
    });
    for (const prefix of ['daily', 'monthly', 'predeploy']) {
      expect(ages[`dumps/${prefix}/`]).toBeDefined();
    }
  });

  it('t4g.medium with standard credits; instance and EIP exist only with a source bundle', () => {
    expect(template.Parameters['InstanceType']?.Default).toBe('t4g.medium');
    expect(template.Parameters['CpuCredits']?.Default).toBe('standard');
    for (const name of ['Instance', 'ElasticIp', 'ElasticIpAssociation']) {
      expect(resource(name).Condition).toBe('CreateInstance');
    }
  });

  it('embeds deploy/install/user-data.sh verbatim, and user data holds no secret', () => {
    const body =
      readRepositoryFile('deploy/install/user-data.sh').split(
        '# --- BEGIN user-data body ---\n',
      )[1] ?? '';
    const embedded = body
      .split('\n')
      .map((line) => (line.trim() === '' ? line : `              ${line}`))
      .join('\n');
    expect(body.length).toBeGreaterThan(100);
    expect(templateText).toContain(embedded);
    expect(body).not.toMatch(/API_KEY|PASSWORD/);
  });
});
