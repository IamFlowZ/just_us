import { describe, expect, it } from 'vitest';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '../../testing/vote-fixtures.js';
import { WebRouteKeyInvalidError } from '../errors.js';
import { VOTE_BUILT_PATH_PATTERN } from '../route-patterns.js';
import { toVoteStaticPaths } from './vote-static-paths.js';

describe('toVoteStaticPaths', () => {
  it('gives every fixture its rest parameter and passes the view through as props', () => {
    const views = VOTE_FIXTURE_NAMES.map(loadVoteFixture);
    const paths = toVoteStaticPaths(views);
    expect(paths.map((path) => path.params.vote)).toEqual([
      'us/119/2/house/100',
      'us/119/2/house/243',
      'us/119/1/house/2',
      'us/119/2/senate/244',
      'us/119/2/senate/242',
      'us/119/2/senate/241',
      'us/119/1/senate/546',
      'us/119/2/senate/9',
      'in/2026/house/403',
      'in/2026/senate/12',
      'in/2026/house/8',
      'in/2026/house/134',
    ]);
    expect(paths.map((path) => path.props.view)).toEqual(views);
    for (const path of paths) {
      expect(`votes/${path.params.vote}/index.html`).toMatch(VOTE_BUILT_PATH_PATTERN);
    }
  });

  it('stops the build when two votes resolve to one path', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const twin = { ...view, routeKey: { ...view.routeKey, sourceId: '119-2-100-copy' } };
    expect(() => toVoteStaticPaths([view, twin])).toThrow(WebRouteKeyInvalidError);
  });

  it('stops the build on an impossible key', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const broken = { ...view, routeKey: { ...view.routeKey, congressSession: null } };
    expect(() => toVoteStaticPaths([broken])).toThrow(WebRouteKeyInvalidError);
  });
});
