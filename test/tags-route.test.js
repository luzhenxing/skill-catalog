import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../index.js';
import { identityFor } from '../catalog-core.js';

const owner = { principal: { kind: 'owner' } };
const demo = { name: 'demo', description: 'A demo', invocation: { userInvocable: true }, source: 'user-dsh', provider: 'filesystem', path: 'C:\\skills\\demo\\SKILL.md' };
const bundled = { ...demo, name: 'built-in', source: 'bundled' };
const TMP = fileURLToPath(new URL('../.tmp/', import.meta.url));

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

async function send(route, { action = 'assign', params = {}, sessionId = 's1', csrf = 'tag', peer = owner, headers = {}, omitPeer = false, method = 'POST' } = {}) {
  const entries = [...(sessionId === null ? [] : [['sessionId', sessionId]]), ...(action === null ? [] : [['action', action]]), ...Object.entries(params)];
  const url = '/skill-catalog/api/tags?' + entries.map(([name, value]) => encodeURIComponent(name) + '=' + encodeURIComponent(value)).join('&');
  const res = response();
  const req = { headers: { ...(csrf === null ? {} : { 'x-skill-catalog-request': csrf }), ...headers }, method, url };
  if (omitPeer) await route.handler(req, res);
  else await route.handler(req, res, peer);
  return { res, body: res.body ? JSON.parse(res.body) : null };
}

async function withServices(run, { marks } = {}) {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(join(TMP, 'tags-route-'));
  const tagsFile = join(root, 'tags.json');
  const marksFile = join(root, 'marks.json');
  if (marks) await (await import('node:fs/promises')).writeFile(marksFile, JSON.stringify(marks));
  try {
    const { ctx, calls } = services();
    apply(ctx, { tagsFile, marksFile });
    const route = calls.find(item => item?.path === '/skill-catalog/api/tags');
    const listRoute = calls.find(item => item?.path === '/skill-catalog/api');
    assert.ok(route);
    await run({ root, tagsFile, marksFile, route, listRoute, ctx, calls });
  } finally { await rm(root, { recursive: true, force: true }); }
}

async function listCatalog(listRoute) {
  const res = response();
  await listRoute.handler({ headers: { authorization: 'owner' }, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, res, owner);
  return { res, body: JSON.parse(res.body) };
}

test('tag route validates method, CSRF, owner, session, action and identity before writing', async () => {
  await withServices(async ({ tagsFile, route }) => {
    assert.equal((await send(route, { method: 'GET', csrf: null })).res.statusCode, 405);
    assert.equal((await send(route, { csrf: null })).res.statusCode, 403);
    assert.equal((await send(route, { csrf: 'mark' })).res.statusCode, 403);
    assert.equal((await send(route, { peer: { principal: { kind: 'browser' } } })).res.statusCode, 403);
    assert.equal((await send(route, { omitPeer: true, headers: {} })).res.statusCode, 401);
    assert.equal((await send(route, { peer: owner, csrf: null, headers: { authorization: 'owner' } })).res.statusCode, 403);
    assert.equal((await send(route, { action: null })).res.statusCode, 400);
    assert.equal((await send(route, { action: 'explode' })).res.statusCode, 400);
    assert.equal((await send(route, { sessionId: 'missing' })).res.statusCode, 404);
    assert.equal((await send(route, { params: { identity: 'unknown', tags: 'self' } })).res.statusCode, 404);
    assert.equal((await send(route, { action: 'create', params: { identity: identityFor(demo), name: '常用', color: 'rainbow' } })).res.statusCode, 400);
    assert.equal((await send(route, { action: 'create', params: { identity: identityFor(demo), name: '常用', color: 'red' } })).res.statusCode, 200);
    assert.equal((await send(route, { params: { identity: identityFor(demo), tags: 'missing' } })).res.statusCode, 400);
    assert.equal((await send(route, { params: { identity: identityFor(demo), tags: 'builtin' } })).res.statusCode, 400);
    assert.equal((await send(route, { action: 'update', params: { tagId: 'missing', name: '常用', color: 'red' } })).res.statusCode, 404);
    assert.equal((await send(route, { action: 'delete', params: { tagId: 'missing' } })).res.statusCode, 404);
    assert.equal(JSON.parse(await readFile(tagsFile, 'utf8')).tags.length, 4);
  });
});

test('catalog returns the shared tags, per-skill tag IDs, built-in auto tagging and global usage counts', async () => {
  await withServices(async ({ listRoute, route, tagsFile }) => {
    const initial = await listCatalog(listRoute);
    assert.equal(initial.res.statusCode, 200);
    assert.deepEqual(initial.body.tags.map(tag => [tag.id, tag.name, tag.color, tag.usageCount]), [
      ['self', '自建', 'green', 0], ['third-party', '第三方', 'orange', 0], ['builtin', '内置', 'blue', 1],
    ]);
    assert.equal(initial.body.tags[2].builtin, true);
    assert.deepEqual(initial.body.skills[0].tagIds, []);
    assert.deepEqual(initial.body.skills[1].tagIds, ['builtin']);
    assert.equal(Object.hasOwn(initial.body.skills[0], 'sourceMark'), false);
    assert.match(initial.body.skills[0].provenance.evidence === '' ? 'no evidence' : initial.body.skills[0].provenance.evidence, /no evidence|安装记录/);
    await assert.rejects(() => readFile(tagsFile, 'utf8'), error => error.code === 'ENOENT');

    const created = await send(route, { action: 'create', params: { identity: identityFor(demo), name: ' 常用 ', color: 'violet' } });
    assert.equal(created.res.statusCode, 200);
    const custom = created.body.tags.find(tag => tag.name === '常用');
    assert.ok(custom.id);
    assert.equal(custom.color, 'violet');
    assert.equal(custom.usageCount, 1);
    assert.deepEqual(created.body.skills[0].tagIds, [custom.id]);
    assert.deepEqual(created.body.skills[1].tagIds, ['builtin']);
    assert.match(custom.id, /^[a-z0-9][a-z0-9-]{0,79}$/);

    const assigned = await send(route, { params: { identity: identityFor(demo), tags: ['self', custom.id, 'third-party'].join(',') } });
    assert.equal(assigned.res.statusCode, 200);
    assert.deepEqual(assigned.body.skills[0].tagIds, ['self', custom.id, 'third-party']);
    assert.deepEqual(assigned.body.tags.map(tag => tag.usageCount), [1, 1, 1, 1]);

    const bundledTags = await send(route, { params: { identity: identityFor(bundled), tags: 'self' } });
    assert.deepEqual(bundledTags.body.skills[1].tagIds, ['self', 'builtin']);
    assert.equal(bundledTags.body.tags.find(tag => tag.id === 'builtin').usageCount, 1);
    assert.equal(bundledTags.body.tags.find(tag => tag.id === 'self').usageCount, 2);
  });
});

test('tag route can create a library-only tag without a skill identity', async () => {
  await withServices(async ({ route, tagsFile }) => {
    const created = await send(route, { action: 'create', params: { name: ' 待用 ', color: 'pink' } });
    assert.equal(created.res.statusCode, 200);
    const tag = created.body.tags.find(item => item.name === '待用');
    assert.ok(tag?.id);
    assert.equal(tag.color, 'pink');
    assert.equal(tag.usageCount, 0);
    assert.deepEqual(created.body.skills.map(skill => skill.tagIds), [[], ['builtin']]);
    const saved = JSON.parse(await readFile(tagsFile, 'utf8'));
    assert.deepEqual(saved.assignments, {});

    const unknownIdentity = await send(route, { action: 'create', params: { identity: 'unknown', name: '另一个', color: 'pink' } });
    assert.equal(unknownIdentity.res.statusCode, 404);
    const missingAssignIdentity = await send(route, { params: { tags: 'self' } });
    assert.equal(missingAssignIdentity.res.statusCode, 404);
    const savedAfterRejects = JSON.parse(await readFile(tagsFile, 'utf8'));
    assert.equal(savedAfterRejects.tags.some(item => item.name === '另一个'), false);
    assert.deepEqual(savedAfterRejects.assignments, {});
  });
});

test('tag route persists create, update, assign and delete across a fresh host instance', async () => {
  let saved;
  await withServices(async ({ root, tagsFile, route, listRoute }) => {
    const created = await send(route, { action: 'create', params: { identity: identityFor(demo), name: '常用', color: 'red' } });
    const id = created.body.tags.find(tag => tag.name === '常用').id;
    const renamed = await send(route, { action: 'update', params: { tagId: id, name: '常用工具', color: 'teal' } });
    assert.equal(renamed.res.statusCode, 200);
    assert.equal(renamed.body.tags.find(tag => tag.id === id).name, '常用工具');
    assert.equal(renamed.body.tags.find(tag => tag.id === id).color, 'teal');
    const duplicate = await send(route, { action: 'update', params: { tagId: id, name: '自建', color: 'teal' } });
    assert.equal(duplicate.res.statusCode, 409);
    assert.equal(duplicate.body.code, 'duplicate-name');
    const cleared = await send(route, { params: { identity: identityFor(demo), tags: '' } });
    assert.deepEqual(cleared.body.skills[0].tagIds, []);
    assert.equal(cleared.body.tags.find(tag => tag.id === id).usageCount, 0);
    await send(route, { params: { identity: identityFor(demo), tags: id } });

    const second = services();
    apply(second.ctx, { tagsFile, marksFile: join(root, 'marks.json') });
    const secondList = await listCatalog(second.calls.find(item => item?.path === '/skill-catalog/api'));
    const secondRoute = second.calls.find(item => item?.path === '/skill-catalog/api/tags');
    assert.equal(secondList.body.tags.find(tag => tag.id === id).name, '常用工具');
    assert.deepEqual(secondList.body.skills[0].tagIds, [id]);

    const removed = await send(secondRoute, { action: 'delete', params: { tagId: id } });
    assert.equal(removed.res.statusCode, 200);
    assert.equal(removed.body.tags.some(tag => tag.id === id), false);
    assert.deepEqual(removed.body.skills[0].tagIds, []);
    const savedFile = JSON.parse(await readFile(tagsFile, 'utf8'));
    assert.equal(savedFile.tags.some(tag => tag.id === id), false);
    assert.deepEqual(savedFile.assignments, {});
    saved = savedFile;
  });
  assert.ok(saved);
});

test('route lets the built-in tag be recolored but never renamed or deleted', async () => {
  await withServices(async ({ route, tagsFile }) => {
    const recolored = await send(route, { action: 'update', params: { tagId: 'builtin', name: '内置', color: 'pink' } });
    assert.equal(recolored.res.statusCode, 200);
    assert.equal(recolored.body.tags.find(tag => tag.id === 'builtin').color, 'pink');
    assert.deepEqual(recolored.body.skills[1].tagIds, ['builtin']);

    const rename = await send(route, { action: 'update', params: { tagId: 'builtin', name: '外部', color: 'pink' } });
    assert.equal(rename.res.statusCode, 400);
    assert.equal(rename.body.code, 'builtin-tag');
    const remove = await send(route, { action: 'delete', params: { tagId: 'builtin' } });
    assert.equal(remove.res.statusCode, 400);
    assert.equal(remove.body.code, 'builtin-tag');
    const saved = JSON.parse(await readFile(tagsFile, 'utf8'));
    assert.equal(saved.tags.find(tag => tag.id === 'builtin').name, '内置');
    assert.equal(saved.tags.find(tag => tag.id === 'builtin').color, 'pink');
  });
});

test('route keeps self and third-party presets while allowing rename and recolor', async () => {
  await withServices(async ({ route, tagsFile }) => {
    for (const id of ['self', 'third-party']) {
      const removed = await send(route, { action: 'delete', params: { tagId: id } });
      assert.equal(removed.res.statusCode, 400);
      assert.equal(removed.body.code, 'preset-tag');
    }
    const renamed = await send(route, { action: 'update', params: { tagId: 'self', name: '我的', color: 'teal' } });
    assert.equal(renamed.res.statusCode, 200);
    assert.equal(renamed.body.tags.find(tag => tag.id === 'self').name, '我的');
    assert.equal(renamed.body.tags.find(tag => tag.id === 'self').color, 'teal');
    const third = await send(route, { action: 'update', params: { tagId: 'third-party', name: '社区', color: 'purple' } });
    assert.equal(third.res.statusCode, 200);
    assert.equal(third.body.tags.find(tag => tag.id === 'third-party').name, '社区');
    assert.equal(third.body.tags.find(tag => tag.id === 'third-party').color, 'purple');
    const saved = JSON.parse(await readFile(tagsFile, 'utf8'));
    assert.deepEqual(saved.tags.map(tag => tag.id).slice(0, 2), ['self', 'third-party']);
    assert.equal(saved.tags.find(tag => tag.id === 'third-party').name, '社区');
  });
});

test('first catalog read migrates legacy marks without touching them, and a fresh start needs no mark data', async () => {
  const old = { version: 1, marks: { [identityFor(demo)]: 'self', [identityFor(bundled)]: 'third-party' } };
  await withServices(async ({ tagsFile, marksFile, listRoute }) => {
    const original = await readFile(marksFile, 'utf8');
    const first = await listCatalog(listRoute);
    assert.deepEqual(first.body.skills[0].tagIds, ['self']);
    assert.deepEqual(first.body.skills[1].tagIds, ['third-party', 'builtin']);
    assert.equal(first.body.tags.find(tag => tag.id === 'self').usageCount, 1);
    assert.equal(first.body.tags.find(tag => tag.id === 'third-party').usageCount, 1);
    assert.equal(await readFile(marksFile, 'utf8'), original);
    assert.equal(JSON.parse(await readFile(tagsFile, 'utf8')).assignments[identityFor(demo)][0], 'self');
  }, { marks: old });
});

test('tag route returns a bounded 500 when the catalog cannot be read and leaves no tags file', async () => {
  await withServices(async ({ ctx, route, tagsFile }) => {
    ctx.skills.snapshot = async () => { throw new Error('disk path C:\\private\\tags failed'); };
    const failed = await send(route, { action: 'create', params: { identity: identityFor(demo), name: '常用', color: 'red' } });
    assert.equal(failed.res.statusCode, 500);
    assert.equal(failed.body.error, 'Internal server error');
    assert.equal(JSON.stringify(failed.body).includes('private'), false);
    await assert.rejects(() => readFile(tagsFile, 'utf8'), error => error.code === 'ENOENT');
  });
});

test('the obsolete marks and sync routes are not registered', () => {
  const { ctx, calls } = services();
  apply(ctx);
  assert.equal(calls.some(item => item?.path === '/skill-catalog/api/marks'), false);
  assert.equal(calls.some(item => item?.path === '/skill-catalog/api/sync'), false);
  assert.deepEqual(calls.filter(item => item?.path).map(item => item.path).sort(), ['/skill-catalog/api', '/skill-catalog/api/summaries', '/skill-catalog/api/tags', '/skill-catalog/api/update-check']);
});
