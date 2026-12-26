import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCatalog, readDetail, apply, hashSkillDirectory, hashSkillWellKnown } from '../index.js';
import { refreshSummaries } from '../bilingual.js';

// Tests use a small committed fixture, never the machine's local summaries.
refreshSummaries(fileURLToPath(new URL('./fixtures/summaries.json', import.meta.url)));

const skill = { name: 'demo', description: 'A demo', invocation: { userInvocable: true }, source: 'user-dsh', provider: 'filesystem' };
function services() {
  const calls = [];
  const agent = { id: 's1', session: {}, scope: { id: 'agent-scope' } };
  const ctx = {
    effect: cleanup => { calls.push({ cleanup }); },
    connection: { admit: ({ headers }) => headers.authorization === 'owner' ? { peer: { principal: { kind: 'owner' } } } : { rejection: 401 } },
    webServer: { register: route => { calls.push(route); return () => {}; } },
    sessionController: { testAgent: agent, resolveAgent: async sessionId => sessionId === 's1' ? { agent } : { error: 'unknown session' } },
    workingDirectory: { get: session => session === agent.session ? 'C:\\project' : 'wrong' },
    skills: { snapshot: async options => { calls.push(options); return { complete: true, skills: [skill] }; }, get: async (name, options) => { calls.push(options); return name === 'demo' ? { ...skill, content: 'Instructions' } : undefined; } }
  };
  return { ctx, calls };
}
test('catalog selects resolved session scope and cwd', async () => {
  const { ctx, calls } = services();
  const catalog = await readCatalog(ctx, 's1');
  assert.equal(catalog.skills[0].name, 'demo');
  assert.equal(calls[0].cwd, 'C:\\project');
  assert.equal(calls[0].scope, ctx.sessionController.testAgent);
});
test('catalog adds only a locally matching Chinese summary without changing English original', async () => {
  const { ctx } = services();
  ctx.skills.snapshot = async () => ({ complete: true, skills: [
    { ...skill, name: 'test-driven-development', description: 'Use when implementing any feature or bugfix, before writing implementation code' },
    { ...skill, name: 'test-driven-development', description: 'A different Skill with the same name' },
    { ...skill, name: 'plain-english', description: 'An untranslated skill' }
  ] });
  const result = await readCatalog(ctx, 's1');
  assert.match(result.skills[0].translations.zh.brief, /测试/);
  assert.match(result.skills[0].translations.zh.description, /测试/);
  assert.notEqual(result.skills[0].translations.zh.brief, result.skills[0].translations.zh.description);
  assert.equal(result.skills[0].description, 'Use when implementing any feature or bugfix, before writing implementation code');
  assert.equal(result.skills[1].translations, undefined);
  assert.equal(result.skills[2].translations, undefined);
});
test('detail refuses unknown or non-catalog skill', async () => {
  const { ctx } = services();
  await assert.rejects(() => readCatalog(ctx, 'not-s1'), /session/i);
  await assert.rejects(() => readDetail(ctx, 's1', 'missing'), /skill/i);
});
test('route returns the current session catalog and detail for its owner', async () => {
  const { ctx, calls } = services();
  apply(ctx);
  const route = calls[0];
  function response() { return { statusCode: 200, writeHead(code) { this.statusCode = code; return this; }, end(body) { this.body = body; } }; }
  const list = response();
  await route.handler({ headers: { authorization: 'owner' }, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, list);
  assert.equal(list.statusCode, 200);
  assert.equal(JSON.parse(list.body).skills[0].canUse, true);
  const detail = response();
  await route.handler({ headers: { authorization: 'owner' }, method: 'GET', url: '/skill-catalog/api?sessionId=s1&detail=demo' }, detail);
  assert.equal(JSON.parse(detail.body).body, 'Instructions');
});
test('current WebServer peer is accepted once and invalid peers are rejected', async () => {
  const { ctx, calls } = services();
  let admitted = 0;
  ctx.connection.admit = () => { admitted++; throw new Error('must not re-admit a current-host request'); };
  apply(ctx);
  const route = calls.find(item => item?.path === '/skill-catalog/api');
  function response() { return { statusCode: 200, writeHead(code) { this.statusCode = code; return this; }, end(body) { this.body = body; } }; }
  const peer = { principal: { kind: 'owner' } };
  const ok = response();
  await route.handler({ headers: {}, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, ok, peer);
  assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).skills[0].canUse, true);
  assert.equal(admitted, 0);
  const denied = response();
  await route.handler({ headers: {}, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, denied, { principal: { kind: 'browser' } });
  assert.equal(denied.statusCode, 403);
  assert.equal(admitted, 0);
  const missing = response();
  await route.handler({ headers: {}, method: 'GET', url: '/skill-catalog/api?sessionId=not-s1' }, missing, peer);
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).error, 'Session not available');
});
test('route returns a bounded JSON error without leaking internal failures', async () => {
  const { ctx, calls } = services();
  ctx.skills.snapshot = async () => { throw new Error('disk path C:\\private\\catalog failed'); };
  apply(ctx);
  const route = calls.find(item => item?.path === '/skill-catalog/api');
  function response() { return { statusCode: 200, writeHead(code) { this.statusCode = code; return this; }, end(body) { this.body = body; } }; }
  const failed = response();
  await route.handler({ headers: {}, method: 'GET', url: '/skill-catalog/api?sessionId=s1' }, failed, { principal: { kind: 'owner' } });
  assert.equal(failed.statusCode, 500);
  assert.equal(JSON.parse(failed.body).error, 'Internal server error');
});
test('catalog stays usable if an external Skill has an unsupported cache identity', async () => {
  const { ctx } = services();
  ctx.skills.snapshot = async () => ({ complete: true, skills: [skill, { ...skill, name: 'unusual_skill', source: 'runtime' }] });
  const result = await readCatalog(ctx, 's1');
  assert.equal(result.skills.length, 2);
  assert.equal(result.skills[1].provenance.kind, 'unconfirmed');
});
test('safe Git-tree hash matches the Git blob and tree object fixtures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-hash-'));
  try {
    await writeFile(join(root, 'SKILL.md'), 'hello\n');
    // Git: blob ce013625030ba8dba906f756967f9e9ca394464a, tree 456850a02c40a8f6f5c712a17f7a0af65b0e9a79.
    assert.equal(await hashSkillDirectory(root), '456850a02c40a8f6f5c712a17f7a0af65b0e9a79');
    await writeFile(join(root, 'other.md'), 'new content');
    assert.notEqual(await hashSkillDirectory(root), '456850a02c40a8f6f5c712a17f7a0af65b0e9a79');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('catalog detects a new skills CLI install on each read without disclosing lock fields', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-provenance-'));
  const former = process.env.DSH_AGENTS_HOME;
  process.env.DSH_AGENTS_HOME = root;
  try {
    const directory = join(root, 'skills', 'demo');
    const path = join(directory, 'SKILL.md');
    await mkdir(directory, { recursive: true });
    await writeFile(path, '---\nname: demo\ndescription: A demo\n---\n');
    const { ctx } = services();
    ctx.skills.snapshot = async () => ({ complete: true, skills: [{ ...skill, source: 'user-agents', path, metadata: { author: 'not proof' } }] });
    assert.deepEqual((await readCatalog(ctx, 's1')).skills[0].provenance, { kind: 'unconfirmed', evidence: '' });
    const record = { source: 'vendor/repo', sourceType: 'github', sourceUrl: 'https://github.com/vendor/repo.git', skillPath: 'skills/demo/SKILL.md', skillFolderHash: await hashSkillDirectory(directory), installedAt: 'secret-time' };
    await writeFile(join(root, '.skill-lock.json'), JSON.stringify({ version: 3, skills: { demo: record } }));
    assert.equal(await hashSkillDirectory(directory), record.skillFolderHash);
    const result = await readCatalog(ctx, 's1');
    assert.deepEqual(result.skills[0].provenance, {
      kind: 'third-party',
      evidence: 'skills CLI 安装记录与目录哈希一致',
      modified: false,
      install: { sourceType: 'github', label: 'https://github.com/vendor/repo', url: 'https://github.com/vendor/repo' }
    });
    assert.equal(JSON.stringify(result).includes('secret-time'), false);
    assert.equal(JSON.stringify(result).includes('vendor/repo.git'), false);
    assert.equal(JSON.stringify(result).includes('skillFolderHash'), false);
    await writeFile(path, 'changed after installation');
    const changed = (await readCatalog(ctx, 's1')).skills[0].provenance;
    assert.equal(changed.kind, 'third-party');
    assert.equal(changed.modified, true);
    assert.equal(changed.install.label, 'https://github.com/vendor/repo');
    await writeFile(join(root, '.skill-lock.json'), '{broken');
    assert.equal((await readCatalog(ctx, 's1')).skills[0].provenance.kind, 'unconfirmed');
    await rm(join(root, '.skill-lock.json'));
    const outsideLock = join(await mkdtemp(join(tmpdir(), 'skill-catalog-lock-source-')), 'remote.json');
    try {
      await writeFile(outsideLock, JSON.stringify({ version: 3, skills: { demo: record } }));
      await symlink(outsideLock, join(root, '.skill-lock.json'), 'file');
      assert.equal((await readCatalog(ctx, 's1')).skills[0].provenance.kind, 'unconfirmed');
    } finally {
      await rm(join(outsideLock, '..'), { recursive: true, force: true });
    }
  } finally {
    if (former === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = former;
    await rm(root, { recursive: true, force: true });
  }
});

test('safe tree hash rejects symlinks and excessive or unsupported content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-hash-'));
  const external = await mkdtemp(join(tmpdir(), 'skill-catalog-external-'));
  try {
    await writeFile(join(root, 'SKILL.md'), 'valid');
    await symlink(join(external, 'missing'), join(root, 'linked'), 'file');
    assert.equal(await hashSkillDirectory(root), null);
    await rm(join(root, 'linked'));
    await writeFile(join(root, 'huge'), Buffer.alloc(1024 * 1024 + 1));
    assert.equal(await hashSkillDirectory(root), null);
    await rm(join(root, 'huge'));
    await symlink(external, join(root, 'nested'), 'junction');
    assert.equal(await hashSkillDirectory(root), null);
    await rm(join(root, 'nested'));
    const nested = join(root, 'nested');
    await mkdir(nested);
    await writeFile(join(nested, 'over-limit'), Buffer.alloc(1024 * 1024 + 1));
    assert.equal(await hashSkillDirectory(root), null);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(external, { recursive: true, force: true });
  }
});

test('safe well-known hash matches the skills CLI digest format and changes with the file tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-well-known-hash-'));
  try {
    await writeFile(join(root, 'SKILL.md'), 'hello\n');
    assert.equal(await hashSkillWellKnown(root), 'sha256:a10361fc0b63cb944e9b94894be050fc6cac71cbd327b05d5379e13cf0235f78');
    await writeFile(join(root, 'other.md'), 'new content');
    assert.notEqual(await hashSkillWellKnown(root), 'sha256:a10361fc0b63cb944e9b94894be050fc6cac71cbd327b05d5379e13cf0235f78');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('catalog verifies a well-known install, reports its source and time, and marks local edits', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-well-known-'));
  const former = process.env.DSH_AGENTS_HOME;
  process.env.DSH_AGENTS_HOME = root;
  try {
    const directory = join(root, 'skills', 'demo');
    const path = join(directory, 'SKILL.md');
    await mkdir(directory, { recursive: true });
    await writeFile(path, 'original');
    const digest = await hashSkillWellKnown(directory);
    const lock = { version: 3, skills: { demo: {
      source: 'open.feishu.cn', sourceType: 'well-known', sourceBaseUrl: 'https://open.feishu.cn',
      sourceUrl: 'https://open.feishu.cn/.well-known/skills/demo/SKILL.md',
      skillFolderHash: '', wellKnownDigest: digest, installedAt: '2026-12-10T01:35:15.166Z'
    } } };
    await writeFile(join(root, '.skill-lock.json'), JSON.stringify(lock));
    const { ctx } = services();
    ctx.skills.snapshot = async () => ({ complete: true, skills: [{ ...skill, source: 'user-agents', path }] });
    const installed = (await readCatalog(ctx, 's1')).skills[0].provenance;
    assert.deepEqual(installed, {
      kind: 'third-party', evidence: 'skills CLI 安装记录与目录哈希一致', modified: false,
      install: { sourceType: 'well-known', label: 'open.feishu.cn', url: 'https://open.feishu.cn', installedAt: '2026-12-10T01:35:15.166Z' }
    });
    await writeFile(path, 'edited locally');
    const modified = (await readCatalog(ctx, 's1')).skills[0].provenance;
    assert.equal(modified.kind, 'third-party');
    assert.equal(modified.modified, true);
    assert.equal(modified.install.installedAt, '2026-12-10T01:35:15.166Z');
  } finally {
    if (former === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = former;
    await rm(root, { recursive: true, force: true });
  }
});

test('catalog never follows a symlinked skill directory when matching a lock hash', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-provenance-'));
  const outside = await mkdtemp(join(tmpdir(), 'skill-catalog-outside-'));
  const former = process.env.DSH_AGENTS_HOME;
  process.env.DSH_AGENTS_HOME = root;
  try {
    const externalFile = join(outside, 'SKILL.md');
    await writeFile(externalFile, 'external source');
    const skillDir = join(root, 'skills', 'demo');
    await mkdir(join(root, 'skills'), { recursive: true });
    await symlink(outside, skillDir, 'junction');
    const record = { source: 'vendor/repo', sourceType: 'github', sourceUrl: 'https://github.com/vendor/repo.git', skillPath: 'SKILL.md', skillFolderHash: await hashSkillDirectory(outside) };
    await writeFile(join(root, '.skill-lock.json'), JSON.stringify({ version: 3, skills: { demo: record } }));
    const { ctx } = services();
    ctx.skills.snapshot = async () => ({ complete: true, skills: [{ ...skill, source: 'user-agents', path: join(skillDir, 'SKILL.md') }] });
    assert.equal((await readCatalog(ctx, 's1')).skills[0].provenance.kind, 'unconfirmed');
  } finally {
    if (former === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = former;
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('catalog rejects symlinked skill files escaping the configured agents root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-provenance-'));
  const outside = await mkdtemp(join(tmpdir(), 'skill-catalog-outside-'));
  const former = process.env.DSH_AGENTS_HOME;
  process.env.DSH_AGENTS_HOME = root;
  try {
    const directory = join(root, 'skills', 'demo');
    await mkdir(directory, { recursive: true });
    const external = join(outside, 'SKILL.md');
    await writeFile(external, 'outside');
    const path = join(directory, 'SKILL.md');
    await symlink(external, path, 'file');
    await writeFile(join(root, '.skill-lock.json'), JSON.stringify({ version: 3, skills: { demo: { source: 'vendor/repo', sourceType: 'github', sourceUrl: 'https://github.com/vendor/repo.git', skillPath: 'skills/demo/SKILL.md', skillFolderHash: 'a'.repeat(40) } } }));
    const { ctx } = services();
    ctx.skills.snapshot = async () => ({ complete: true, skills: [{ ...skill, source: 'user-agents', path }] });
    assert.equal((await readCatalog(ctx, 's1')).skills[0].provenance.kind, 'unconfirmed');
  } finally {
    if (former === undefined) delete process.env.DSH_AGENTS_HOME;
    else process.env.DSH_AGENTS_HOME = former;
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('route refuses unauthenticated requests before resolving a session', async () => {
  const { ctx, calls } = services();
  apply(ctx);
  const route = calls[0];
  assert.equal(route.path, '/skill-catalog/api');
  const response = {
    headersSent: false, statusCode: 200,
    setHeader() {}, end(body) { this.body = body; },
    writeHead(code) { this.statusCode = code; return this; }
  };
  await route.handler({ headers: {}, url: '/skill-catalog/api?sessionId=s1' }, response);
  assert.equal(response.statusCode, 401);
  assert.equal(calls.filter(call => call && call.cwd).length, 0);
});
