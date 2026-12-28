/**
 * Adversarial checks of the CloudFormation stack (M2-10 tester): who can reach the box, and what
 * the instance role can do to the backups.
 */
import { describe, expect, it } from 'vitest';
import { parseCloudFormationFile, variableReference } from './deploy-files.js';

interface PolicyStatement {
  readonly Effect: string;
  readonly Action: string | readonly string[];
  readonly Resource: unknown;
  readonly Condition?: unknown;
}
const template = parseCloudFormationFile('deploy/aws/staging-stack.yaml') as {
  Conditions: Record<string, unknown>;
  Resources: Record<string, { Properties: Record<string, unknown>; DeletionPolicy?: string }>;
};
const properties = (name: string): Record<string, unknown> => {
  const found = template.Resources[name];
  if (found === undefined) {
    throw new Error(`missing resource ${name}`);
  }
  return found.Properties;
};
const statements = (): readonly PolicyStatement[] => {
  const policies = properties('InstanceRole')['Policies'] as {
    PolicyDocument: { Statement: PolicyStatement[] };
  }[];
  return policies.flatMap((policy) => policy.PolicyDocument.Statement);
};
const actionsOf = (statement: PolicyStatement): readonly string[] =>
  typeof statement.Action === 'string' ? [statement.Action] : statement.Action;

/** Everything the instance role may do. Adding a line here is a security decision. */
const ALLOWED_ROLE_ACTIONS: ReadonlySet<string> = new Set([
  's3:PutObject',
  's3:GetObject',
  's3:ListBucket',
]);

describe('staging stack: network exposure', () => {
  it('port 22 needs a key pair as well as a CIDR (no SSH unless keyed)', () => {
    // DEFECT (minor): AllowSsh checks only SshCidr, so a CIDR without a key pair opens port 22 to a
    // host nobody can log in to by key.
    const allowSsh = JSON.stringify(template.Conditions['AllowSsh']);
    expect(allowSsh).toContain('UseKeyPair');
  });

  it('the only ingress rule outside the security group definition is the SSH one', () => {
    const ingressResources = Object.entries(template.Resources).filter(
      ([, resource]) => (resource as { Type?: string }).Type === 'AWS::EC2::SecurityGroupIngress',
    );
    expect(ingressResources.map(([name]) => name)).toEqual(['SshIngress']);
  });
});

describe('staging stack: the instance role cannot erase or exfiltrate more than it must', () => {
  it('every statement is Allow, names no wildcard action and no wildcard resource', () => {
    for (const statement of statements()) {
      expect(statement.Effect).toBe('Allow');
      for (const action of actionsOf(statement)) {
        expect(action).toMatch(/^s3:[A-Za-z]+$/);
        expect(ALLOWED_ROLE_ACTIONS.has(action), action).toBe(true);
      }
      expect(JSON.stringify(statement.Resource)).not.toMatch(/"\*"/);
    }
  });

  it('writes only under dumps/ and digests/, and can read only dumps/, seed/ and source/', () => {
    const putting = statements().filter((statement) =>
      actionsOf(statement).includes('s3:PutObject'),
    );
    expect(putting).toHaveLength(1);
    expect(putting[0]?.Resource).toEqual([
      { '!Sub': `${variableReference('Bucket.Arn')}/dumps/*` },
      { '!Sub': `${variableReference('Bucket.Arn')}/digests/*` },
    ]);
    const getting = statements().filter((statement) =>
      actionsOf(statement).includes('s3:GetObject'),
    );
    for (const statement of getting) {
      expect(JSON.stringify(statement.Resource)).not.toMatch(/Bucket\.Arn}\/\*"/);
      // The box writes digests and never needs to read one back (M2-26).
      expect(JSON.stringify(statement.Resource)).not.toContain('digests');
    }
  });

  it('may list only the four prefixes', () => {
    const listing = statements().filter((statement) =>
      actionsOf(statement).includes('s3:ListBucket'),
    );
    expect(listing.map((statement) => statement.Condition)).toEqual([
      { StringLike: { 's3:prefix': ['dumps/*', 'seed/*', 'source/*', 'digests/*'] } },
    ]);
  });

  it('keeps the bucket private: ACLs off, public access blocked, no bucket policy', () => {
    const bucket = properties('Bucket');
    expect(bucket['AccessControl']).toBeUndefined();
    expect(bucket['OwnershipControls']).toEqual({
      Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }],
    });
    expect(Object.values(bucket['PublicAccessBlockConfiguration'] as object)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    const types = Object.values(template.Resources).map(
      (resource) => (resource as { Type?: string }).Type,
    );
    expect(types).not.toContain('AWS::S3::BucketPolicy');
  });

  it('grants nothing that changes versioning, lifecycle, policy or ACLs', () => {
    const everyAction = statements().flatMap(actionsOf);
    expect(
      everyAction.filter((action) =>
        /Put(Bucket|Lifecycle|ObjectAcl|ObjectVersion)|Delete|Policy/.test(action),
      ),
    ).toEqual([]);
  });

  it('the bucket is retained when the stack is deleted or replaced', () => {
    expect(template.Resources['Bucket']).toMatchObject({
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    });
  });

  it('the root volume is encrypted', () => {
    const mappings = properties('Instance')['BlockDeviceMappings'] as {
      Ebs: { Encrypted: boolean };
    }[];
    expect(mappings.every((mapping) => mapping.Ebs.Encrypted === true)).toBe(true);
  });
});
