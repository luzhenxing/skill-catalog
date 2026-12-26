import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Load the browser client without mounting UI; the same hook used by the
// other client tests exposes the update-check request and response validator.
let factory;
const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
vm.runInNewContext(code, {
  URL,
  URLSearchParams,
  window: { __ModuleLoader__: { load(module) { factory = module.factory; } } },
});
let api;
const requireForTest = () => ({ createElement() {} });
requireForTest.__skillCatalogTest = (_draft, clientApi) => { api = clientApi; };
factory(requireForTest);

const checkedAt = '2026-01-01T00:00:00.000Z';
const result = (overrides = {}) => ({ status: 'current', upstreamChanged: false, localModified: false, checkedAt, ...overrides });
const upstream = (overrides = {}) => result({ status: 'upstream-updated', upstreamChanged: true, files: [{ path: 'SKILL.md', change: 'modified' }], fileCount: 1, filesTruncated: false, ...overrides });

test('update result validator accepts every supported status and file-diff shape', () => {
  for (const value of [
    result(),
    result({ status: 'local-modified', localModified: true }),
    upstream(),
    upstream({ files: null }),
    upstream({ files: [] }),
    result({ status: 'both-changed', upstreamChanged: true, localModified: true, files: [{ path: 'run.sh', change: 'modified' }] }),
    upstream({ moved: { from: 'skills/demo', to: 'archive/demo', sameContent: true }, files: [], fileCount: 0 }),
    upstream({ locationMissing: true, files: null }),
    { status: 'unavailable', reason: 'rate-limited' },
    { status: 'unavailable', reason: 'http-error', httpStatus: 500 },
  ]) {
    assert.equal(api.validUpdateResult(value), true, JSON.stringify(value));
  }
});

test('update result validator rejects inconsistent statuses, malformed diffs and unbounded payloads', () => {
  for (const value of [
    null, [], 'current', {},
    result({ status: 'unknown' }),
    result({ upstreamChanged: true }),
    result({ localModified: true }),
    result({ status: 'local-modified', localModified: false }),
    result({ status: 'upstream-updated', upstreamChanged: true, localModified: true }),
    result({ status: 'both-changed', upstreamChanged: true, localModified: false }),
    upstream({ files: 'SKILL.md' }),
    upstream({ files: [{ path: '', change: 'modified' }] }),
    upstream({ files: [{ path: 'SKILL.md', change: 'renamed' }] }),
    upstream({ files: Array.from({ length: 501 }, (_, index) => ({ path: `file-${index}.md`, change: 'modified' })) }),
    upstream({ files: [{ path: 'x'.repeat(4097), change: 'modified' }] }),
    upstream({ moved: { from: '', to: 'archive/demo', sameContent: true } }),
    upstream({ moved: { from: 'skills/demo', to: 3, sameContent: true } }),
    { status: 'unavailable' },
    { status: 'unavailable', reason: '' },
    { status: 'unavailable', reason: 'x'.repeat(101) },
  ]) {
    assert.equal(api.validUpdateResult(value), false, JSON.stringify(value));
  }
});

test('requestUpdateCheck posts session and skill identity with CSRF header and returns validated results', async () => {
  const signal = new AbortController().signal;
  const identity = JSON.stringify(['filesystem', 'user-agents', 'C:\\skills\\demo\\SKILL.md', 'demo']);
  const seen = [];
  const payload = upstream({ status: 'both-changed', localModified: true });
  const fetcher = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const value = await api.requestUpdateCheck('session with space', identity, signal, fetcher);
  // The vm-loaded client parses JSON in its own realm.
  assert.deepEqual(JSON.parse(JSON.stringify(value)), payload);
  assert.equal(seen.length, 1);
  const url = new URL(seen[0].url, 'http://localhost');
  assert.equal(url.pathname, '/skill-catalog/api/update-check');
  assert.equal(url.searchParams.get('sessionId'), 'session with space');
  assert.equal(url.searchParams.get('identity'), identity);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.credentials, 'same-origin');
  assert.equal(seen[0].init.headers['x-skill-catalog-request'], 'update-check');
  assert.equal(seen[0].init.signal, signal);
});

test('requestUpdateCheck surfaces bounded server error codes and rejects non-JSON or malformed successes', async () => {
  const signal = new AbortController().signal;
  const reply = (body, status = 200) => async () => new Response(body, { status });
  await assert.rejects(() => api.requestUpdateCheck('s1', 'id', signal, reply(JSON.stringify({ error: 'Skill not found', code: 'update-not-found' }), 404)), error => {
    assert.equal(error.message, 'Skill not found');
    assert.equal(error.code, 'update-not-found');
    return true;
  });
  await assert.rejects(() => api.requestUpdateCheck('s1', 'id', signal, reply('<html>login</html>', 502)), error => {
    assert.equal(error.message, 'Update check failed');
    assert.equal(error.code, undefined);
    return true;
  });
  await assert.rejects(() => api.requestUpdateCheck('s1', 'id', signal, reply('<html>login</html>', 200)), { message: 'Update check response was not valid JSON' });
  await assert.rejects(() => api.requestUpdateCheck('s1', 'id', signal, reply(JSON.stringify({ status: 'current' }), 200)), { message: 'Invalid update check response' });
  await assert.rejects(() => api.requestUpdateCheck('s1', 'id', signal, reply(JSON.stringify(result()), 500)), error => {
    assert.equal(error.message, 'Update check failed');
    return true;
  });
});
