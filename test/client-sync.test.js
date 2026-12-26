import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let factory;
const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
vm.runInNewContext(code, { URL, window: { __ModuleLoader__: { load(module) { factory = module.factory; } } } });
let api;
const requireForTest = name => {
  if (name === 'react') return { createElement() {} };
  throw new Error(`unexpected require: ${name}`);
};
requireForTest.__skillCatalogTest = (_draft, clientApi) => { api = clientApi; };
factory(requireForTest);

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const plain = value => JSON.parse(JSON.stringify(value));

test('source mark is explicit POST for current session, identity and value, with no client Skill data', async () => {
  assert.equal(typeof api?.requestSetMark, 'function');
  let request;
  const body = { skills: [{ name: 'demo', sourceMark: 'self' }], complete: true };
  const result = await api.requestSetMark('session A&?', '["filesystem","user-agents",null,"demo"]', 'self', undefined, async (...args) => {
    request = args;
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
  assert.equal(request[0], '/skill-catalog/api/marks?sessionId=session%20A%26%3F&identity=%5B%22filesystem%22%2C%22user-agents%22%2Cnull%2C%22demo%22%5D&mark=self');
  assert.equal(request[1].method, 'POST');
  assert.equal(request[1].credentials, 'same-origin');
  assert.equal(request[1].headers['x-skill-catalog-request'], 'mark');
  assert.equal(Object.hasOwn(request[1], 'body'), false);
  assert.deepEqual(plain(result), body);
});

test('non-JSON or empty HTTP responses become readable errors instead of parse exceptions', async () => {
  const empty = { ok: false, status: 400, text: async () => '' };
  await assert.rejects(() => api.getJson('one', null, undefined, async () => empty), /请求失败 \(400\)/);
  const html = { ok: true, status: 200, text: async () => '<html>proxy error</html>' };
  await assert.rejects(() => api.getJson('one', null, undefined, async () => html), /响应格式错误 \(200\)/);
  const serverError = { ok: false, status: 403, text: async () => JSON.stringify({ error: 'Forbidden' }) };
  await assert.rejects(() => api.getJson('one', null, undefined, async () => serverError), /Forbidden/);
  await assert.rejects(() => api.requestSetMark('one', '["p","s",null,"demo"]', 'self', undefined, async () => ({ ok: false, status: 502, text: async () => '<html>bad gateway</html>' })), /Source mark request failed/);
  await assert.rejects(() => api.requestSetMark('one', '["p","s",null,"demo"]', 'self', undefined, async () => ({ ok: true, status: 200, text: async () => 'not json' })), /not valid JSON/);
  const ok = await api.requestSetMark('one', '["p","s",null,"demo"]', '', undefined, async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ skills: [] }) }));
  assert.deepEqual(plain(ok), { skills: [] });
});

test('category prefers built-in and persisted manual marks, otherwise uses verified provenance', () => {
  assert.equal(typeof api?.category, 'function');
  assert.equal(api.category({ source: 'bundled', provenance: { kind: 'unconfirmed' } }), 'bundled');
  assert.equal(api.category({ source: 'user-agents', provenance: { kind: 'bundled' } }), 'bundled');
  assert.equal(api.category({ source: 'user-agents', sourceMark: 'self', provenance: { kind: 'third-party' } }), 'self');
  assert.equal(api.category({ source: 'user-agents', sourceMark: 'third-party', provenance: { kind: 'unconfirmed' } }), 'third-party');
  assert.equal(api.category({ source: 'user-agents', provenance: { kind: 'third-party' } }), 'third-party');
  assert.equal(api.category({ source: 'user-agents', sourceMark: 'admin', provenance: { kind: 'unconfirmed' } }), 'unconfirmed');
  assert.equal(api.category({ source: 'custom' }), 'unconfirmed');
});

test('only HTTPS install URLs become clickable and anchors isolate the opened page', () => {
  assert.equal(typeof api?.safeInstallUrl, 'function');
  assert.equal(api.safeInstallUrl('https://github.com/owner/repo'), 'https://github.com/owner/repo');
  assert.equal(api.safeInstallUrl('https://open.feishu.cn'), 'https://open.feishu.cn/');
  for (const url of ['http://github.com/owner/repo', 'javascript:alert(1)', 'file:///C:/secret', 'https://user:pass@example.com/', '', null, 'x'.repeat(2049)]) {
    assert.equal(api.safeInstallUrl(url), '', String(url));
  }
  assert.match(code, /target: '_blank', rel: 'noopener noreferrer'/);
});

test('source marks are server-backed and the UI never calls GitHub sync or reads localStorage', () => {
  assert.equal(typeof api?.requestSetMark, 'function');
  assert.doesNotMatch(code, /source-sync|sourceSearch|api\/sync|syncSources|createSyncController/);
  assert.doesNotMatch(code, /localStorage|setMarks|readMarks|saveMark/);
  assert.match(code, /\/skill-catalog\/api\/marks\?/);
  assert.match(code, /x-skill-catalog-request': 'mark'/);
  const render = code.slice(code.indexOf('skills.map(skill => {'));
  assert.match(render, /skill\.sourceMark/);
  assert.match(render, /skill\.provenance\?\.modified === true/);
  assert.match(render, /installedAt/);
  assert.match(render, /safeInstallUrl\(install\?\.url\)/);
});

test('summary completion is an explicit same-origin POST for the current session', async () => {
  assert.equal(typeof api?.requestSummaryBatch, 'function');
  let request;
  const body = { catalog: { skills: [], complete: true }, summaries: { processed: 1, remaining: 0 } };
  const result = await api.requestSummaryBatch('session A&?', undefined, async (...args) => {
    request = args;
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
  assert.equal(request[0], '/skill-catalog/api/summaries?sessionId=session%20A%26%3F');
  assert.equal(request[1].method, 'POST');
  assert.equal(request[1].credentials, 'same-origin');
  assert.equal(request[1].headers['x-skill-catalog-request'], 'summarize');
  assert.equal(Object.hasOwn(request[1], 'body'), false);
  assert.deepEqual(plain(result), body);
});

test('summary request exposes JSON errors and code, and rejects non-JSON responses', async () => {
  await assert.rejects(() => api.requestSummaryBatch('one', undefined, async () => ({ ok: false, status: 409, text: async () => JSON.stringify({ error: 'No model is available', code: 'no-model' }) })), error => error.message === 'No model is available' && error.code === 'no-model');
  await assert.rejects(() => api.requestSummaryBatch('one', undefined, async () => ({ ok: false, status: 502, text: async () => '<html>bad gateway</html>' })), /Summary request failed/);
  await assert.rejects(() => api.requestSummaryBatch('one', undefined, async () => ({ ok: true, status: 200, text: async () => 'not json' })), /not valid JSON/);
});

test('summary controller completes batches in order and accumulates progress', async () => {
  assert.equal(typeof api?.createSummaryController, 'function');
  const controller = api.createSummaryController();
  const events = [];
  let calls = 0;
  await controller.run('one', 7, async () => {
    calls++;
    return calls === 1
      ? { catalog: { skills: [{ name: 'first' }], complete: true }, summaries: { processed: 2, remaining: 1 } }
      : { catalog: { skills: [{ name: 'first' }, { name: 'second' }, { name: 'third' }], complete: true }, summaries: { processed: 1, remaining: 0 } };
  }, () => true, (data, state) => events.push({ data, state }), 3);
  assert.equal(calls, 2);
  assert.equal(controller.pending(), false);
  assert.deepEqual(events.map(event => event.state.phase), ['pending', 'progress', 'done']);
  assert.equal(events[1].state.completed, 2);
  assert.equal(events[1].state.remaining, 1);
  assert.equal(events[2].state.completed, 3);
  assert.equal(events[2].state.remaining, 0);
  assert.equal(events[2].data.catalog.skills.length, 3);
});

test('summary controller stops on a failed skill or server stop reason without retrying it', async () => {
  const controller = api.createSummaryController();
  const events = [];
  let calls = 0;
  await controller.run('one', 1, async () => {
    calls++;
    return { catalog: { skills: [], complete: true }, summaries: { processed: 1, remaining: 4, stoppedReason: 'error', failedName: 'demo' } };
  }, () => true, (_data, state) => events.push(state), 5);
  assert.equal(calls, 1);
  assert.equal(events.at(-1).phase, 'done');
  assert.equal(events.at(-1).stoppedReason, 'error');
  assert.equal(events.at(-1).failedName, 'demo');
  assert.equal(events.at(-1).completed, 1);
  assert.equal(events.at(-1).remaining, 4);
});

test('summary cancellation is single-flight and ignores a late response', async () => {
  const controller = api.createSummaryController();
  const pending = deferred();
  const events = [];
  let calls = 0;
  const task = controller.run('one', 1, () => { calls++; return pending.promise; }, () => true, (_data, state) => events.push(state), 2);
  assert.equal(controller.pending(), true);
  const duplicate = controller.run('one', 1, async () => { calls++; throw new Error('must not start'); }, () => true, () => {});
  await duplicate;
  assert.equal(calls, 1);
  controller.cancel();
  pending.resolve({ catalog: { skills: [], complete: true }, summaries: { processed: 1, remaining: 0 } });
  await task;
  assert.equal(events.length, 1);
  assert.equal(events[0].phase, 'pending');
  assert.equal(controller.pending(), false);
});

test('summary controller rejects invalid counts and reports network failure only while current', async () => {
  const controller = api.createSummaryController();
  const invalidEvents = [];
  await controller.run('one', 0, async () => ({ catalog: { skills: [], complete: true }, summaries: { processed: Infinity, remaining: -5 } }), () => true, (_data, state) => invalidEvents.push(state), 1);
  assert.equal(invalidEvents.at(-1).phase, 'error');
  assert.equal(controller.pending(), false);
  let state;
  await controller.run('one', 0, async () => { throw new Error('network unreachable'); }, () => true, (_data, next) => { state = next; });
  assert.equal(state.phase, 'error');
  assert.equal(state.error, 'network unreachable');
  assert.equal(controller.pending(), false);
  await controller.run('one', 0, async () => ({ catalog: { skills: [], complete: true }, summaries: { processed: 0, remaining: 0 } }), () => true, (_data, next) => { state = next; }, 0);
  assert.equal(state.phase, 'done');
});

test('UI places summary completion before refresh and exposes stop only while working', () => {
  assert.match(code, /btn\(summaryLabel, \(\) => summarizeMissing\(\)/);
  assert.match(code, /summaryBusy && btn\(t\.stopSummarizing, \(\) => stopSummaries\(\)/);
  assert.ok(code.indexOf('btn(summaryLabel') < code.indexOf('btn(t.refresh'));
  assert.match(code, /!currentCatalog \|\| !currentCatalog\.complete/);
  assert.match(code, /setSummaryState\(\{ \.\.\.state, sessionId, revision \}\);/);
});
