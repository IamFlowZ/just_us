/**
 * Stack safety (M2-10 review, MAJOR 2): no stack operation may terminate or replace the box, which
 * holds the system of record between nightly dumps.
 */
import { describe, expect, it } from 'vitest';
import { parseCloudFormationFile, readRepositoryFile } from './deploy-files.js';

const template = parseCloudFormationFile('deploy/aws/staging-stack.yaml') as {
  Parameters: Record<string, { Type: string; Default?: unknown }>;
  Resources: Record<
    string,
    { DeletionPolicy?: string; UpdateReplacePolicy?: string; Properties: Record<string, unknown> }
  >;
};
const stackScript = readRepositoryFile('deploy/laptop/stack.sh');

describe('staging stack: the instance survives updates and deletes', () => {
  it.each(['Instance', 'ElasticIp', 'Bucket'])(
    '%s is retained on delete and on replacement',
    (name) => {
      expect(template.Resources[name]).toMatchObject({
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
      });
    },
  );

  it('the root volume outlives the instance', () => {
    const mappings = template.Resources['Instance']?.Properties['BlockDeviceMappings'] as {
      Ebs: { DeleteOnTermination: boolean };
    }[];
    expect(mappings.map((mapping) => mapping.Ebs.DeleteOnTermination)).toEqual([false]);
  });

  it('the AMI is a concrete ID parameter, never re-resolved from SSM on update', () => {
    expect(template.Parameters['ImageId']).toEqual(
      expect.objectContaining({ Type: 'AWS::EC2::Image::Id' }),
    );
    expect(template.Parameters['ImageId']?.Default).toBeUndefined();
    expect(readRepositoryFile('deploy/aws/staging-stack.yaml')).not.toMatch(
      /AWS::SSM::Parameter::Value|resolve:ssm/,
    );
  });
});

describe('stack.sh: change sets that would destroy the box are refused', () => {
  it('keeps previous parameter values on update instead of sending blanks', () => {
    expect(stackScript).toContain('UsePreviousValue: true');
    expect(stackScript).toMatch(/parameter SourceBundleKey "\$key" "\$key_given"/);
    expect(stackScript).not.toContain('cloudformation deploy');
  });

  it('pins the AMI from the Canonical SSM parameter only when creating', () => {
    expect(stackScript).toMatch(
      /if \[\[ "\$change_set_type" == CREATE \]\]; then\n\s*ami="\$\(aws ssm get-parameter/,
    );
  });

  it('inspects the change set and refuses Remove or Replacement of protected resources without --allow-replace', () => {
    expect(stackScript).toContain('create-change-set');
    expect(stackScript).toContain('readonly PROTECTED_RESOURCES="Instance ElasticIp Bucket"');
    expect(stackScript).toContain(
      '.Action == "Remove" or .Replacement == "True" or .Replacement == "Conditional"',
    );
    expect(stackScript).toMatch(
      /if \[\[ -n "\$dangerous" && "\$allow_replace" == false \]\]; then\n\s*cfn delete-change-set/,
    );
    expect(stackScript.indexOf('cfn execute-change-set')).toBeGreaterThan(
      stackScript.indexOf('"$dangerous"'),
    );
  });
});

describe('staging stack: dumps cannot be overwritten away', () => {
  it('the bucket is versioned and noncurrent versions expire', () => {
    const bucket = template.Resources['Bucket']?.Properties ?? {};
    expect(bucket['VersioningConfiguration']).toEqual({ Status: 'Enabled' });
    const rules = (bucket['LifecycleConfiguration'] as { Rules: Record<string, unknown>[] }).Rules;
    expect(rules.some((rule) => rule['NoncurrentVersionExpiration'] !== undefined)).toBe(true);
  });
});
