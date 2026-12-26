import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, hashSkillDirectory } from '../index.js';
import { identityFor } from '../catalog-core.js';

const owner = { principal: { kind: 'owner' } };
const TMP = fileURLToPath(new URL('../.tmp/', import.meta.url));
const hash = char => char.repeat(40);
const base = { description: 'A demo', invocation: { userInvocable: true }, source: 'user-agents', provider: 'filesystem' };

function response() {
  return { statusCode: 200, headers: {}, writeHead(code, headers = {}) { this.statusCode = code; this.headers = headers; return this; }, end(body) { this.body = body; } };
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
}

async function send(route, { method = 'POST', sessionId = 's1', identity = 'valid', csrf = 'update-check', peer = owner, omitPeer = false, headers = {} } = {}) {
  const entries = [...(sessionId === null ? [] : [['sessionId', sessionId]]), ...(identity === null ? [] : [['identity', identity]])];
  const url = '/skill-catalog/api/update-check' + (entries.length ? '?' + entries.map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value)).join('&') : '');
  const req = { headers: { ...(csrf === null ? {} : { 'x-skill-catalog-request': csrf }), ...headers }, method, url };
  const res = response();
  if (omitPeer) await route.handler(req, res);
  else await route.handler(req, res, peer);
  return { res, body: res.body ? JSON.parse(res.body) : null };
}

async function withUpdateRoute(run, { recordOverrides = {}, writeRecord = true } = {}) {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(join(TMP, 'update-route-'));
  const former = process.env.DSH_AGENTS_HOME;
  process.env.DSH_AGENTS_HOME = root;
  try {
    const directory = join(root, 'skills', 'demo');
    const path = join(directory, 'SKILL.md');
    await mkdir(directory, { recursive: true });
    await writeFile(path, '---\nname: demo\ndescription: A demo\n---\n');
    const demo = { ...base, name: 'demo', path };
    const manual = { ...base, name: 'manual', path: join(root, 'skills', 'manual', 'SKILL.md') };
    const folderHash = await hashSkillDirectory(directory);
    assert.match(folderHash, /^[a-f0-9]{40}$/);
    const record = {
      source: 'acme/skills', sourceType: 'github', sourceUrl: 'https://github.com/acme/skills.git',
      skillPath: 'skills/demo/SKILL.md', skillFolderHash: folderHash, installedAt: '2026-01-01T00:00:00.000Z',
      ...recordOverrides,
    };
    if (writeRecord) await writeFile(join(root, '.skill-lock.json'), JSON.stringify({ version: 3, skills: { demo: record } }));
    const calls = [];
    const fetchCalls = [];
    const agent = { id: 's1', session: {}, scope: { id: 'agent-scope' } };
    const ctx = {
      effect: cleanup => { calls.push({ cleanup }); },
      connection: { admit: ({ headers }) => headers.authorization === 'owner' ? { peer: owner } : { rejection: 401 } },
      webServer: { register: route => { calls.push(route); return () => {}; } },
      sessionController: { resolveAgent: async sessionId => sessionId === 's1' ? { agent } : { error: 'unknown session' } },
      workingDirectory: { get: session => session === agent.session ? 'C:\\project' : 'wrong' },
      skills: { snapshot: async () => ({ complete: true, skills: [demo, manual] }) },
    };
    apply(ctx, {
      updateTimeoutMs: 1000,
      updateFetch: async (url, init) => {
        fetchCalls.push({ url, init });
        return jsonResponse({ sha: hash('b'), truncated: false, tree: [{ path: 'skills/demo', type: 'tree', sha: folderHash }] });
      },
    });
    const route = calls.find(item => item?.path === '/skill-catalog/api/update-check');
    assert.ok(route);
    await run({ root, directory, route, ctx, calls, fetchCalls, demo, manual, identity: identityFor(demo), manualIdentity: identityFor(manual), folderHash });
  } finally {
    if (former === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = former;
    await rm(root, { recursive: true, force: true });
  }
}

test('update route enforces admission, method, CSRF header, identity and ownership of the target skill', async () => {
  await withUpdateRoute(async ({ route, identity, manualIdentity, fetchCalls }) => {
    assert.equal((await send(route, { method: 'GET', identity })).res.statusCode, 405);
    assert.equal((await send(route, { csrf: null, identity })).res.statusCode, 403);
    assert.equal((await send(route, { csrf: 'tag', identity })).res.statusCode, 403);
    assert.equal((await send(route, { peer: { principal: { kind: 'browser' } }, identity })).res.statusCode, 403);
    assert.equal((await send(route, { omitPeer: true, headers: {}, identity })).res.statusCode, 401);
    assert.equal((await send(route, { sessionId: null, identity })).res.statusCode, 400);
    assert.equal((await send(route, { sessionId: 'unknown-session', identity })).res.statusCode, 404);
    const invalid = await send(route, { identity: null });
    assert.equal(invalid.res.statusCode, 400);
    assert.equal(invalid.body.code, 'update-invalid');
    assert.equal((await send(route, { identity: 'x'.repeat(2049) })).res.statusCode, 400);
    const unknown = await send(route, { identity: 'unknown' });
    assert.equal(unknown.res.statusCode, 404);
    assert.equal(unknown.body.code, 'update-not-found');
    const unsupported = await send(route, { identity: manualIdentity });
    assert.equal(unsupported.res.statusCode, 400);
    assert.equal(unsupported.body.code, 'update-unsupported');
    assert.equal(fetchCalls.length, 0);
  });
});

test('update route resolves the server-side lock record and returns only bounded public facts', async () => {
  await withUpdateRoute(async ({ route, identity, fetchCalls, folderHash, root }) => {
    const result = await send(route, { identity });
    assert.equal(result.res.statusCode, 200);
    assert.equal(result.res.headers['Content-Type'], 'application/json; charset=utf-8');
    assert.equal(result.res.headers['Cache-Control'], 'no-store');
    assert.equal(result.body.status, 'current');
    assert.equal(result.body.upstreamChanged, false);
    assert.equal(result.body.localModified, false);
    assert.equal(Number.isFinite(Date.parse(result.body.checkedAt)), true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, 'https://api.github.com/repos/acme/skills/git/trees/HEAD?recursive=1');
    assert.equal(fetchCalls[0].init.method, 'GET');
    const serialized = JSON.stringify(result.body);
    assert.equal(serialized.includes(folderHash), false);
    assert.equal(serialized.includes(root), false);
    assert.equal(serialized.includes('skills/demo'), false);
  });
});

test('update route reports local-only edits without letting the client supply a path or hash', async () => {
  await withUpdateRoute(async ({ route, identity, demo, fetchCalls }) => {
    await writeFile(demo.path, 'changed after install');
    const result = await send(route, { identity });
    assert.equal(result.res.statusCode, 200);
    assert.equal(result.body.status, 'local-modified');
    assert.equal(result.body.upstreamChanged, false);
    assert.equal(result.body.localModified, true);
    assert.equal(fetchCalls.length, 1);
  });
});

test('update route refuses a lock record whose source URL was tampered with', async () => {
  await withUpdateRoute(async ({ route, identity, fetchCalls }) => {
    const result = await send(route, { identity });
    assert.equal(result.res.statusCode, 400);
    assert.equal(result.body.code, 'update-unsupported');
    assert.equal(fetchCalls.length, 0);
  }, { recordOverrides: { sourceUrl: 'https://example.invalid/acme/skills.git' } });
});
