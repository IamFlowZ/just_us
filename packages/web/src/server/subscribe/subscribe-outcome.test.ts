import { SubscriberStoreError } from '@just-us/mail';
import { describe, expect, it } from 'vitest';
import { WebSubscriberDatabaseUnavailableError, WebSubscriberRoleInvalidError } from '../errors.js';
import { classifySubscribeFailure } from './subscribe-outcome.js';

describe('classifySubscribeFailure', () => {
  it.each([
    [new WebSubscriberDatabaseUnavailableError('localhost:5433/x', undefined), 'unavailable'],
    [new SubscriberStoreError('x', 'ECONNREFUSED', 'Error'), 'unavailable'],
    [new SubscriberStoreError('x', '57P01', 'Error'), 'unavailable'],
    [new SubscriberStoreError('x', '08006', 'Error'), 'unavailable'],
    [new SubscriberStoreError('x', '23505', 'Error'), 'failed'],
    [new SubscriberStoreError('x', null, 'Error'), 'failed'],
    [new WebSubscriberRoleInvalidError('x', ['y']), 'failed'],
    [new Error('x'), 'failed'],
    ['x', 'failed'],
  ] as const)('%o → %s', (error, kind) => {
    expect(classifySubscribeFailure(error)).toBe(kind);
  });
});
