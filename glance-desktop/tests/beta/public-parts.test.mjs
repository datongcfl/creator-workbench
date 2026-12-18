import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

test('parts forwards public-only qualifier even on fallback and emits only proven public rows', async () => {
  const searches = [];
  const row = (name, fields = {}) => ({ fullName: 'sample/' + name, url: 'https://github.com/sample/' + name, ...fields });
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (args[0] === 'search') {
      searches.push(args);
      if (searches.length === 1) return [row('unknown'), row('internal', { visibility: 'internal', isPrivate: false }), row('private', { visibility: 'private', isPrivate: true })];
      return [row('valid', { visibility: 'public', isPrivate: false }), row('conflicting', { visibility: 'public', isPrivate: true }), row('missing-private-flag', { visibility: 'public' })];
    }
    if (args.join(' ').includes('/starred')) return [];
    throw new Error('unexpected mocked command');
  } });
  const result = await bridge.searchParts({ query: 'markdown' });
  assert.deepEqual(result.items.map((entry) => entry.fullName), ['sample/valid']);
  assert.equal(searches.length, 2);
  assert.equal(searches[0].includes('>=100'), true);
  assert.equal(searches[1].includes('>=100'), false);
  for (const args of searches) {
    assert.equal(args[args.indexOf('--visibility') + 1], 'public');
    assert.deepEqual(args[args.indexOf('--json') + 1].split(',').filter((field) => ['visibility', 'isPrivate'].includes(field)).sort(), ['isPrivate', 'visibility']);
  }
});
