import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../index.js';
import { identityFor } from '../catalog-core.js';

const owner = { principal: { kind: 'owner' } };
const demo = { name: 'demo', description: 'A demo', invocation: { userInvocable: true }, source: 'user-dsh', provider: 'filesystem', path: 'C:\\skills\\demo\\SKILL.md' };
const bundled = { ...demo, name: 'built-in', source: 'bundled' };

function services() {
  const calls = [];
  const agent = { id: 's1', session: {}, scope: { id: 'agent-scope' } };
  const ctx = {
    effect: cleanup => { calls.push({ cleanup }); },
    connection: { admit: ({ headers }) => headers.authorization === 'owner' ? { peer: owner } : { rejection: 401 } },
    webServer: { register: route => { calls.push(route); return () => {}; } },
    sessionController: { resolveAgent: async sessionId => sessionId === 's1' ? { agent } : { error: 'unknown session' } },
    workingDirectory: { get: session => session === agent.session ? 'C:\\project' : 'wrong' },
    skills: { snapshot: async () => ({ complete: true, skills: [demo, bundled] }) },
  };
  return { ctx, calls };
}
function response() {
  return { statusCode: 200, headers: {}, writeHead(code, headers = {}) { this.statusCode = code; this.headers = headers; return this; }, end(body) { this.body = body; } };
}
async function send(route, { method = 'POST', mark = 'self', identity = identityFor(demo), sessionId = 's1', csrf = 'mark', peer = owner, headers = {}, omitPeer = false } = {}) {
  const url = `/skill-catalog/api/marks?sessionId=${encodeURIComponent(sessionId)}&identity=${encodeURIComponent(identity)}&mark=${encodeURIComponent(mark)}`;
  const res = response();
  const req = { headers: { ...(csrf === null ? {} : { 'x-skill-catalog-request': csrf }), ...headers }, method, url };
  if (omitPeer) await route.handler(req, res);
  else await route.handler(req, res, peer);
  return { res, body: res.body ? JSON.parse(res.body) : null };
}

test('source mark route validates method, CSRF, owner, session and identity before writing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-marks-route-'));
  const file = join(root, 'marks.json');
  try {
    const { ctx, calls } = services();
    apply(ctx, { marksFile: file });
    const route = calls.find(item => item?.path === '/skill-catalog/api/marks');
    assert.ok(route);
    assert.equal((await send(route, { method: 'GET', csrf: null })).res.statusCode, 405);
    assert.equal((await send(route, { csrf: null })).res.statusCode, 403);
    assert.equal((await send(route, { peer: { principal: { kind: 'browser' } } })).res.statusCode, 403);
    assert.equal((await send(route, { omitPeer: true, headers: {} })).res.statusCode, 401);
    assert.equal((await send(route, { peer: { principal: { kind: 'owner' } }, csrf: null, headers: { authorization: 'owner' } })).res.statusCode, 403);
    assert.equal((await send(route, { sessionId: 'missing' })).res.statusCode, 404);
    assert.equal((await send(route, { identity: 'unknown' })).res.statusCode, 404);
    assert.equal((await send(route, { mark: 'admin' })).res.statusCode, 400);
    const builtIn = await send(route, { identity: identityFor(bundled) });
    assert.equal(builtIn.res.statusCode, 400);
    assert.match(builtIn.body.error, /fixed source/i);
    await assert.rejects(() => readFile(file, 'utf8'), error => error.code === 'ENOENT');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('source mark route persists, returns the refreshed catalog, and can clear back to automatic provenance', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-marks-route-'));
  const file = join(root, 'marks.json');
  try {
    const first = services();
    apply(first.ctx, { marksFile: file });
    const route = first.calls.find(item => item?.path === '/skill-catalog/api/marks');
    const identity = identityFor(demo);
    const saved = await send(route, { mark: 'self' });
    assert.equal(saved.res.statusCode, 200);
    assert.equal(saved.body.skills[0].sourceMark, 'self');
    assert.equal(saved.body.skills[1].sourceMark, null);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).marks[identity], 'self');

    const second = services();
    apply(second.ctx, { marksFile: file });
    const restartedRoute = second.calls.find(item => item?.path === '/skill-catalog/api/marks');
    const listRoute = second.calls.find(item => item?.path === '/skill-catalog/api');
    const list = response();
    await listRoute.handler({ headers: { authorization: 'owner' }, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, list, owner);
    assert.equal(JSON.parse(list.body).skills[0].sourceMark, 'self');

    const changed = await send(restartedRoute, { mark: 'third-party' });
    assert.equal(changed.body.skills[0].sourceMark, 'third-party');
    const cleared = await send(restartedRoute, { mark: '' });
    assert.equal(cleared.res.statusCode, 200);
    assert.equal(cleared.body.skills[0].sourceMark, null);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).marks, {});
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('source mark route does not write for an incomplete session lookup and reports bounded errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-marks-route-'));
  const file = join(root, 'marks.json');
  try {
    const { ctx, calls } = services();
    ctx.skills.snapshot = async () => { throw new Error('disk path C:\\private\\marks failed'); };
    apply(ctx, { marksFile: file });
    const route = calls.find(item => item?.path === '/skill-catalog/api/marks');
    const failed = await send(route);
    assert.equal(failed.res.statusCode, 500);
    assert.equal(failed.body.error, 'Internal server error');
    assert.equal(JSON.stringify(failed.body).includes('private'), false);
    await assert.rejects(() => readFile(file, 'utf8'), error => error.code === 'ENOENT');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the obsolete sync route is not registered', () => {
  const { ctx, calls } = services();
  apply(ctx);
  assert.equal(calls.some(item => item?.path === '/skill-catalog/api/sync'), false);
  assert.deepEqual(calls.filter(item => item?.path).map(item => item.path).sort(), ['/skill-catalog/api', '/skill-catalog/api/marks', '/skill-catalog/api/summaries']);
});
