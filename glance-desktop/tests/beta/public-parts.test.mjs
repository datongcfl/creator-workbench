import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridge } from '../../../glance-github/github-bridge.mjs';

test('parts uses the GitHub REST search API, walks the star ladder and emits only proven public rows', async () => {
  const searches = [];
  const row = (name, fields = {}) => ({
    full_name: 'sample/' + name,
    description: 'sample ' + name,
    language: 'JavaScript',
    stargazers_count: 500,
    pushed_at: '2026-01-01T00:00:00Z',
    license: { key: 'mit', name: 'MIT' },
    html_url: 'https://github.com/sample/' + name,
    private: false,
    visibility: 'public',
    ...fields,
  });
  const bridge = createBridge({ initialOwner: 'sample', runGhJson: async (args) => {
    if (String(args[1] || '').startsWith('search/repositories?')) {
      searches.push(args);
      if (searches.length === 1) {
        return { items: [
          row('unknown', { private: undefined }),
          row('internal', { visibility: 'internal' }),
          row('private', { visibility: 'private', private: true }),
        ] };
      }
      if (searches.length === 2) {
        return { items: [
          row('valid'),
          row('conflicting', { private: true }),
          row('missing-private-flag', { private: undefined }),
        ] };
      }
      return { items: [row('valid-two'), row('valid-three')] };
    }
    if (args.join(' ').includes('/starred')) return [];
    throw new Error('unexpected mocked command');
  } });
  const result = await bridge.searchParts({ query: 'markdown' });
  assert.deepEqual(result.items.map((entry) => entry.fullName), ['sample/valid', 'sample/valid-two', 'sample/valid-three']);
  assert.equal(searches.length, 3);
  assert.match(searches[0][1], /^search\/repositories\?q=/);
  assert.equal(decodeURIComponent(searches[0][1]).includes('stars:>=100'), true);
  assert.equal(decodeURIComponent(searches[1][1]).includes('stars:>=100'), false);
  assert.equal(decodeURIComponent(searches[1][1]).includes('stars:>=20'), true);
  assert.equal(decodeURIComponent(searches[2][1]).includes('stars:>='), false);
  for (const args of searches) {
    const q = decodeURIComponent(args[1].split('?q=')[1].split('&')[0]);
    assert.equal(q.includes('is:public'), true);
    assert.equal(q.includes('archived:false'), true);
    assert.equal(q.includes('"'), false);
  }
});
