import test from 'node:test';
import assert from 'node:assert/strict';
import { checkGithubUpdate } from '../update-check.js';

const hash = char => char.repeat(40);
const json = (data, init = {}) => new Response(JSON.stringify(data), { status: 200, ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
const target = (overrides = {}) => ({ owner: 'acme', repo: 'skills', directory: 'skills/demo', lockHash: hash('a'), localHash: hash('a'), ...overrides });
const headTree = (dirSha, extra = []) => ({
  sha: hash('b'),
  truncated: false,
  tree: [
    { path: 'skills', type: 'tree', sha: hash('c') },
    { path: 'skills/demo', type: 'tree', sha: dirSha },
    ...extra,
  ],
});

test('update check reports current and local-modified installations with one read-only HEAD tree request', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return json(headTree(hash('a')));
  };
  const current = await checkGithubUpdate(target(), { fetchImpl });
  assert.equal(current.status, 'current');
  assert.equal(current.upstreamChanged, false);
  assert.equal(current.localModified, false);
  assert.equal(Number.isFinite(Date.parse(current.checkedAt)), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/skills/git/trees/HEAD?recursive=1');
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.headers.Accept, 'application/vnd.github+json');
  assert.equal(calls[0].init.headers['User-Agent'], 'skill-catalog-update-check');
  assert.equal(calls[0].init.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.equal(calls[0].url.includes('skills/demo'), false);
  assert.equal(calls[0].url.includes('SKILL.md'), false);

  const local = await checkGithubUpdate(target({ localHash: hash('d') }), { fetchImpl });
  assert.equal(local.status, 'local-modified');
  assert.equal(local.upstreamChanged, false);
  assert.equal(local.localModified, true);
  assert.equal(calls.length, 2);
});

test('update check compares the locked subtree with current GitHub blobs by content and file mode', async () => {
  const newEntries = [
    { path: 'skills/demo/SKILL.md', type: 'blob', sha: hash('1'), mode: '100644' },
    { path: 'skills/demo/run.sh', type: 'blob', sha: hash('2'), mode: '100755' },
    { path: 'skills/demo/added.md', type: 'blob', sha: hash('5'), mode: '100644' },
    { path: 'skills/demo/nested/new.txt', type: 'blob', sha: hash('6'), mode: '100644' },
    { path: 'skills/demo/sub/keep.txt', type: 'blob', sha: hash('7'), mode: '100644' },
    { path: 'skills/other/demo.md', type: 'blob', sha: hash('8'), mode: '100644' },
    { path: 'skills/demo', type: 'tree', sha: hash('b') },
  ];
  const oldTree = {
    sha: hash('a'),
    truncated: false,
    tree: [
      { path: 'SKILL.md', type: 'blob', sha: hash('1'), mode: '100644' },
      { path: 'run.sh', type: 'blob', sha: hash('2'), mode: '100644' },
      { path: 'old.md', type: 'blob', sha: hash('3'), mode: '100644' },
      { path: 'nested/old.txt', type: 'blob', sha: hash('4'), mode: '100644' },
      { path: 'sub/keep.txt', type: 'blob', sha: hash('7'), mode: '100644' },
      { path: 'nested', type: 'tree', sha: hash('9') },
    ],
  };
  const calls = [];
  const result = await checkGithubUpdate(target({ localHash: hash('d') }), {
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return calls.length === 1 ? json(headTree(hash('b'), newEntries)) : json(oldTree);
    },
  });
  assert.equal(result.status, 'both-changed');
  assert.equal(result.upstreamChanged, true);
  assert.equal(result.localModified, true);
  assert.deepEqual(result.files, [
    { path: 'added.md', change: 'added' },
    { path: 'nested/new.txt', change: 'added' },
    { path: 'nested/old.txt', change: 'removed' },
    { path: 'old.md', change: 'removed' },
    { path: 'run.sh', change: 'modified' },
  ]);
  assert.equal(result.fileCount, 5);
  assert.equal(result.filesTruncated, false);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, `https://api.github.com/repos/acme/skills/git/trees/${hash('a')}?recursive=1`);
  assert.equal(calls.every(call => call.init.method === 'GET'), true);
});

test('update check detects a moved upstream folder by the locked tree hash without downloading content', async () => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    return json({ sha: hash('b'), truncated: false, tree: [{ path: 'archive/demo', type: 'tree', sha: hash('a') }] });
  };
  const result = await checkGithubUpdate(target({ localHash: hash('d') }), { fetchImpl });
  assert.equal(result.status, 'both-changed');
  assert.deepEqual(result.moved, { from: 'skills/demo', to: 'archive/demo', sameContent: true });
  assert.deepEqual(result.files, []);
  assert.equal(result.fileCount, 0);
  assert.equal(result.filesTruncated, false);
  assert.equal(calls.length, 1);
});

test('update check reports a missing upstream location and a root-level installation', async () => {
  const missing = await checkGithubUpdate(target(), {
    fetchImpl: async () => json({ sha: hash('b'), truncated: false, tree: [{ path: 'other', type: 'tree', sha: hash('e') }] }),
  });
  assert.equal(missing.status, 'upstream-updated');
  assert.equal(missing.upstreamChanged, true);
  assert.equal(missing.locationMissing, true);
  assert.equal(missing.files, null);
  assert.equal(Object.hasOwn(missing, 'fileCount'), false);

  const root = await checkGithubUpdate(target({ directory: '' }), {
    fetchImpl: async () => json({ sha: hash('a'), truncated: false, tree: [] }),
  });
  assert.equal(root.status, 'current');
});

test('update check keeps the change summary when the old tree or its diff is unavailable', async () => {
  const failedOld = await checkGithubUpdate(target(), {
    fetchImpl: async (_url, init) => {
      return init.method === 'GET' && _url.includes('/HEAD?')
        ? json(headTree(hash('b')))
        : new Response('no', { status: 500 });
    },
  });
  assert.equal(failedOld.status, 'upstream-updated');
  assert.equal(failedOld.files, null);
  assert.equal(failedOld.diffError, 'http-error');
  assert.equal(Object.hasOwn(failedOld, 'fileCount'), false);

  const mismatchedOld = await checkGithubUpdate(target(), {
    fetchImpl: async url => url.includes('/HEAD?')
      ? json(headTree(hash('b')))
      : json({ sha: hash('f'), truncated: false, tree: [] }),
  });
  assert.equal(mismatchedOld.files, null);
  assert.equal(mismatchedOld.diffError, 'invalid-response');
});

test('update check caps the returned file list but reports the full count', async () => {
  const entries = [{ path: 'skills/demo', type: 'tree', sha: hash('b') }];
  for (let index = 0; index < 205; index++) {
    entries.push({ path: `skills/demo/file-${String(index).padStart(3, '0')}.md`, type: 'blob', sha: hash('1'), mode: '100644' });
  }
  const result = await checkGithubUpdate(target(), {
    fetchImpl: async url => url.includes('/HEAD?')
      ? json(headTree(hash('b'), entries))
      : json({ sha: hash('a'), truncated: false, tree: [] }),
  });
  assert.equal(result.files.length, 200);
  assert.equal(result.files[0].path, 'file-000.md');
  assert.equal(result.files[199].path, 'file-199.md');
  assert.equal(result.fileCount, 205);
  assert.equal(result.filesTruncated, true);
});

test('update check rejects unsafe targets and does not fetch for a local directory it cannot read', async () => {
  let called = 0;
  const fetchImpl = async () => { called++; return json(headTree(hash('a'))); };
  for (const bad of [
    null,
    target({ owner: '..' }),
    target({ owner: '.' }),
    target({ repo: '..' }),
    target({ owner: 'a/b' }),
    target({ directory: '../secret' }),
    target({ directory: 'skills/../secret' }),
    target({ directory: '/absolute' }),
    target({ lockHash: 'abc' }),
    target({ localHash: 'z'.repeat(40) }),
  ]) {
    assert.deepEqual(await checkGithubUpdate(bad, { fetchImpl }), { status: 'unavailable', reason: 'invalid-target' });
  }
  assert.deepEqual(await checkGithubUpdate(target({ localHash: null }), { fetchImpl }), { status: 'unavailable', reason: 'local-unreadable' });
  assert.equal(called, 0);
});

test('update check maps GitHub, transport and response failures to bounded reasons', async () => {
  const cases = [
    ['network throw', async () => { throw new Error('offline'); }, {}, { status: 'unavailable', reason: 'network' }],
    ['http 500', async () => new Response('server error', { status: 500 }), {}, { status: 'unavailable', reason: 'http-error', httpStatus: 500 }],
    ['rate limit 403', async () => ({ ok: false, status: 403, headers: { 'x-ratelimit-remaining': '0' } }), {}, { status: 'unavailable', reason: 'rate-limited', httpStatus: 403 }],
    ['rate limit 429', async () => new Response('slow down', { status: 429 }), {}, { status: 'unavailable', reason: 'rate-limited', httpStatus: 429 }],
    ['invalid JSON', async () => new Response('<html>not json</html>', { status: 200 }), {}, { status: 'unavailable', reason: 'invalid-response' }],
    ['invalid sha', async () => json({ sha: 'not-a-sha', tree: [] }), {}, { status: 'unavailable', reason: 'invalid-response' }],
    ['missing tree', async () => json({ sha: hash('b'), truncated: false }), {}, { status: 'unavailable', reason: 'invalid-response' }],
    ['truncated tree', async () => json({ sha: hash('b'), truncated: true, tree: [] }), {}, { status: 'unavailable', reason: 'tree-truncated' }],
    ['declared content-length', async () => new Response(JSON.stringify(headTree(hash('a'))), { status: 200, headers: { 'content-length': '1000' } }), { maxResponseBytes: 100 }, { status: 'unavailable', reason: 'response-too-large' }],
  ];
  for (const [label, fetchImpl, options, expected] of cases) {
    assert.deepEqual(await checkGithubUpdate(target(), { fetchImpl, ...options }), expected, label);
  }
});

test('update check enforces the response byte cap while streaming', async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('12345'));
      controller.enqueue(encoder.encode('67890'));
      controller.close();
    },
  });
  const fetchImpl = async () => new Response(body, { status: 200 });
  const result = await checkGithubUpdate(target(), { fetchImpl, maxResponseBytes: 8 });
  assert.deepEqual(result, { status: 'unavailable', reason: 'response-too-large' });
});

test('update check times out and honors caller cancellation', async () => {
  const pending = async (_url, { signal }) => {
    if (signal.aborted) throw new Error('already aborted');
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  };
  const timed = await checkGithubUpdate(target(), { fetchImpl: pending, timeoutMs: 15 });
  assert.deepEqual(timed, { status: 'unavailable', reason: 'timeout' });

  const controller = new AbortController();
  controller.abort();
  const canceled = await checkGithubUpdate(target(), { fetchImpl: pending, signal: controller.signal });
  assert.deepEqual(canceled, { status: 'unavailable', reason: 'aborted' });
});
