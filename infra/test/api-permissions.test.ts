import { describe, it, expect, beforeAll } from 'vitest';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { ApiStack } from '../lib/stacks/api-stack.js';
import { AuthStack } from '../lib/stacks/auth-stack.js';
import { DatabaseStack } from '../lib/stacks/database-stack.js';
import { StorageStack } from '../lib/stacks/storage-stack.js';
import { getEnvironmentConfig } from '../lib/config.js';

const env = { account: '123456789012', region: 'us-east-1' };
type Statement = { Action: string | string[]; Resource: unknown };

describe('Lambda permissions', () => {
  let statements: (lambda: string, table: string) => string[];

  beforeAll(() => {
    const app = new cdk.App({
      context: {
        account: env.account,
        frontendDomain: 'staging.example.app',
        apiDomain: 'api-staging.example.app',
        authDomain: 'auth-staging.example.app',
        googleClientSecretArn: 'test/google-secret',
        authCertificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/test-cert',
        'aws:cdk:bundling-stacks': [], // permissions don't need the code
      },
    });
    const config = getEnvironmentConfig(app, 'staging');
    const authStack = new AuthStack(app, 'Auth', { config, env });
    const databaseStack = new DatabaseStack(app, 'Database', { config, env });
    const storageStack = new StorageStack(app, 'Storage', { config, env });
    const template = Template.fromStack(new ApiStack(app, 'Api', { config, env, authStack, databaseStack, storageStack }));

    const policies = Object.entries(template.findResources('AWS::IAM::Policy'));
    /** DynamoDB actions a function's role has on a table, e.g. ('maintenanceCrud', 'Fillups') */
    statements = (lambda, table) => policies
      .filter(([id]) => id.startsWith(`${lambda}Fn`))
      .flatMap(([, policy]) => policy.Properties.PolicyDocument.Statement as Statement[])
      .filter(({ Resource }) => JSON.stringify(Resource).includes(`${table}Table`))
      .flatMap(({ Action }) => Action);
  });

  it('maintenanceCrud can read fill-ups, for the current odometer in reminders, but not change them', () => {
    const actions = statements('maintenanceCrud', 'Fillups');
    expect(actions).toContain('dynamodb:Query');
    expect(actions.filter((a) => /Put|Update|Delete|Write/.test(a))).toEqual([]);
  });

  it.each([['fillupCrud', 'Fillups'], ['maintenanceCrud', 'Maintenance'], ['importData', 'Fillups'], ['importData', 'Maintenance']])(
    '%s has what a transaction on %s needs',
    (lambda, table) => {
      expect(statements(lambda, table)).toEqual(expect.arrayContaining(['dynamodb:Query', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem']));
    },
  );
});
