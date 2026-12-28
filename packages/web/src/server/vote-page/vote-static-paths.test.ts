import { describe, expect, it } from 'vitest';
import { NO_PAGE_TYPES_BUILT } from '../../testing/published-links-for-tests.js';
import { loadVoteFixture, VOTE_FIXTURE_NAMES } from '../../testing/vote-fixtures.js';
import { WebRouteKeyInvalidError, WebStoredDataInvalidError } from '../errors.js';
import { VOTE_BUILT_PATH_PATTERN } from '../route-patterns.js';
import { toVotePageModel } from './vote-page-model.js';
import { toVoteStaticPaths } from './vote-static-paths.js';

describe('toVoteStaticPaths', () => {
  it('gives every fixture its rest parameter and its page model as props', () => {
    const views = VOTE_FIXTURE_NAMES.map(loadVoteFixture);
    const paths = toVoteStaticPaths(views, NO_PAGE_TYPES_BUILT);
    expect(paths.map((path) => path.params.vote)).toEqual([
      'us/119/2/house/100',
      'us/119/2/house/243',
      'us/119/1/house/2',
      'us/119/2/senate/244',
      'us/119/2/senate/242',
      'us/119/2/senate/241',
      'us/119/1/senate/546',
      'us/119/1/senate/531',
      'us/119/1/senate/557',
      'us/119/2/senate/9',
      'in/2026/house/403',
      'in/2026/senate/12',
      'in/2026/house/8',
      'in/2026/house/134',
    ]);
    expect(paths.map((path) => path.props.model)).toEqual(
      views.map((view) => toVotePageModel(view, NO_PAGE_TYPES_BUILT)),
    );
    expect(paths.map((path) => path.props.canonicalPath)).toEqual(
      paths.map((path) => `/votes/${path.params.vote}`),
    );
    for (const path of paths) {
      expect(`votes/${path.params.vote}/index.html`).toMatch(VOTE_BUILT_PATH_PATTERN);
    }
  });

  it('stops the build when two votes resolve to one path', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const twin = { ...view, routeKey: { ...view.routeKey, sourceId: '119-2-100-copy' } };
    expect(() => toVoteStaticPaths([view, twin], NO_PAGE_TYPES_BUILT)).toThrow(
      WebRouteKeyInvalidError,
    );
  });

  it('stops the build on an impossible key', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const broken = { ...view, routeKey: { ...view.routeKey, congressSession: null } };
    expect(() => toVoteStaticPaths([broken], NO_PAGE_TYPES_BUILT)).toThrow(WebRouteKeyInvalidError);
  });

  it('names the vote and a code when a model cannot be built (a malformed stored date)', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const broken = { ...view, votedOn: '2026-02-30' };
    expect(() => toVoteStaticPaths([broken], NO_PAGE_TYPES_BUILT)).toThrow(
      WebStoredDataInvalidError,
    );
    expect(() => toVoteStaticPaths([broken], NO_PAGE_TYPES_BUILT)).toThrow(
      /congress_gov 119-2-100/,
    );
  });

  it('passes a coded error from the model through unchanged', () => {
    const view = loadVoteFixture('us-house-119-2-100');
    const unknownSource = { ...view, source: 'manual' as const };
    expect(() => toVoteStaticPaths([unknownSource], NO_PAGE_TYPES_BUILT)).toThrow(
      /WEB_STORED_DATA_INVALID|Stored votes\.source of manual 119-2-100/,
    );
  });
});
