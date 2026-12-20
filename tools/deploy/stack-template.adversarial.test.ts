/**
 * Adversarial checks of the CloudFormation stack (M2-10 tester): who can reach the box, and what
 * the instance role can do to the backups.
 */
import { describe, expect, it } from 'vitest';
import { parseCloudFormationFile } from './deploy-files.js';

interface PolicyStatement {
  readonly Effect: string;
  readonly Action: string | readonly string[];
  readonly Resource: unknown;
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
      }
      expect(JSON.stringify(statement.Resource)).not.toMatch(/"\*"/);
    }
  });

  it('writes only under dumps/, and can read only dumps/, seed/ and source/', () => {
    const putting = statements().filter((statement) =>
      actionsOf(statement).includes('s3:PutObject'),
    );
    expect(putting).toHaveLength(1);
    expect(JSON.stringify(putting[0]?.Resource)).toMatch(/\/dumps\/\*/);
    expect(JSON.stringify(putting[0]?.Resource)).not.toMatch(/seed|source/);
    const getting = statements().filter((statement) =>
      actionsOf(statement).includes('s3:GetObject'),
    );
    for (const statement of getting) {
      expect(JSON.stringify(statement.Resource)).not.toMatch(/Bucket\.Arn}\/\*"/);
    }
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
