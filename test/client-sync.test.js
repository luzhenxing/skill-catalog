import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

let factory;
const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
vm.runInNewContext(code, { URL, URLSearchParams, window: { __ModuleLoader__: { load(module) { factory = module.factory; } } } });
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

test('tag actions are explicit POST for current session, action and params, with no client Skill data', async () => {
  assert.equal(typeof api?.requestTagAction, 'function');
  const requests = [];
  const respond = async (...args) => {
    requests.push(args);
    return { ok: true, status: 200, text: async () => '{"skills":[],"tags":[]}' };
  };
  const body = { skills: [{ name: 'demo', tagIds: ['self', 'mine'] }], tags: [{ id: 'self' }, { id: 'mine' }], complete: true };
  const result = await api.requestTagAction('session A&?', 'assign', { identity: '["filesystem","user-agents",null,"demo"]', tags: 'self,mine' }, undefined, async (...args) => {
    requests.push(args);
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
  assert.equal(requests[0][0], '/skill-catalog/api/tags?sessionId=session+A%26%3F&action=assign&identity=%5B%22filesystem%22%2C%22user-agents%22%2Cnull%2C%22demo%22%5D&tags=self%2Cmine');
  assert.equal(requests[0][1].method, 'POST');
  assert.equal(requests[0][1].credentials, 'same-origin');
  assert.equal(requests[0][1].headers['x-skill-catalog-request'], 'tag');
  assert.equal(Object.hasOwn(requests[0][1], 'body'), false);
  assert.deepEqual(plain(result), body);

  await api.requestTagAction('one', 'create', { identity: 'id', name: '自建', color: 'green' }, undefined, respond);
  await api.requestTagAction('one', 'update', { tagId: 'tag-1', name: '新名', color: 'blue' }, undefined, respond);
  await api.requestTagAction('one', 'delete', { tagId: 'tag-1' }, undefined, respond);
  await api.requestTagAction('one', 'create', { name: '待用', color: 'teal' }, undefined, respond);
  assert.equal(requests[1][0], '/skill-catalog/api/tags?sessionId=one&action=create&identity=id&name=%E8%87%AA%E5%BB%BA&color=green');
  assert.equal(requests[2][0], '/skill-catalog/api/tags?sessionId=one&action=update&tagId=tag-1&name=%E6%96%B0%E5%90%8D&color=blue');
  assert.equal(requests[3][0], '/skill-catalog/api/tags?sessionId=one&action=delete&tagId=tag-1');
  assert.equal(requests[4][0], '/skill-catalog/api/tags?sessionId=one&action=create&name=%E5%BE%85%E7%94%A8&color=teal');
});

test('tag request exposes JSON errors and code, and rejects non-JSON or empty responses', async () => {
  const rejected = async (response, pattern) => {
    await assert.rejects(() => api.requestTagAction('one', 'delete', { tagId: 'x' }, undefined, async () => response), pattern);
  };
  await assert.rejects(
    () => api.requestTagAction('one', 'create', { identity: 'id', name: '自建', color: 'green' }, undefined, async () => ({ ok: false, status: 409, text: async () => JSON.stringify({ error: '已有同名标签', code: 'duplicate-name' }) })),
    error => error.message === '已有同名标签' && error.code === 'duplicate-name',
  );
  await rejected({ ok: false, status: 502, text: async () => '<html>bad gateway</html>' }, /Tag request failed/);
  await rejected({ ok: false, status: 400, text: async () => '' }, /Tag request failed/);
  await rejected({ ok: true, status: 200, text: async () => 'not json' }, /Tag response was not valid JSON/);
  await rejected({ ok: true, status: 200, text: async () => '' }, /Tag response was not valid JSON/);
});

test('tag names allow 1 to 12 trimmed Unicode characters without control characters', () => {
  assert.equal(typeof api?.safeTagName, 'function');
  assert.equal(api.safeTagName('  自建  '), '自建');
  assert.equal(api.safeTagName('一二三四五六七八九十十一'), '一二三四五六七八九十十一');
  assert.equal(api.safeTagName('一二三四五六七八九十十一二'), '');
  assert.equal(api.safeTagName('😀'.repeat(12)), '😀'.repeat(12));
  assert.equal(api.safeTagName('😀'.repeat(13)), '');
  assert.equal(api.safeTagName('a\nb'), '');
  assert.equal(api.safeTagName('   '), '');
  assert.equal(api.safeTagName(null), '');
});

test('tag helpers pick catalog tags in catalog order and filter all, untagged and one tag', () => {
  assert.equal(typeof api?.tagsForSkill, 'function');
  assert.equal(typeof api?.matchesTagFilter, 'function');
  assert.deepEqual(Array.from(api.TAG_COLORS), ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'pink', 'slate']);
  const tags = [{ id: 'self', name: '自建' }, { id: 'builtin', name: '内置' }, { id: 'mine', name: '我的' }];
  assert.deepEqual([...api.tagsForSkill({ tagIds: ['mine', 'builtin', 'missing'] }, tags)].map(tag => tag.id), ['builtin', 'mine']);
  assert.deepEqual([...api.tagsForSkill({ tagIds: ['missing'] }, tags)], []);
  assert.deepEqual([...api.tagsForSkill(null, tags)], []);
  assert.deepEqual([...api.tagsForSkill({ tagIds: 'mine' }, tags)], []);
  assert.equal(api.matchesTagFilter({ tagIds: ['mine'] }, 'all', tags), true);
  assert.equal(api.matchesTagFilter({ tagIds: ['mine'] }, 'untagged', tags), false);
  assert.equal(api.matchesTagFilter({ tagIds: [] }, 'untagged', tags), true);
  assert.equal(api.matchesTagFilter({ tagIds: ['ghost'] }, 'untagged', tags), true);
  assert.equal(api.matchesTagFilter({ tagIds: ['mine'] }, 'mine', tags), true);
  assert.equal(api.matchesTagFilter({ tagIds: ['mine'] }, 'self', tags), false);
  assert.equal(api.matchesTagFilter({ tagIds: ['ghost'] }, 'ghost', tags), false);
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

test('tags are server-backed, and the UI exposes colored multi-tag editing and management without old source classification', () => {
  assert.equal(typeof api?.requestTagAction, 'function');
  assert.doesNotMatch(code, /source-sync|sourceSearch|api\/sync|syncSources|createSyncController/);
  assert.doesNotMatch(code, /localStorage|setMarks|readMarks|saveMark|requestSetMark/);
  assert.doesNotMatch(code, /\/skill-catalog\/api\/marks/);
  assert.doesNotMatch(code, /我创建的|第三方安装|来源未确认/);
  assert.match(code, /\/skill-catalog\/api\/tags\?/);
  assert.match(code, /x-skill-catalog-request': 'tag'/);
  for (const color of api.TAG_COLORS) assert.match(code, new RegExp(`\\.sc-tag-${color}\\{--tag-c:`));
  assert.match(code, /h\(FilterBar, \{ tags: currentTags, activeFilter, disabled:/);
  assert.match(code, /onManage: openTagManager/);
  assert.match(code, /matchesTagFilter\(skill, activeFilter, currentTags\)/);
  assert.match(code, /tagNames?|skillTags\.map\(tag => tag\.name\)/);
  const render = code.slice(code.indexOf('skills.map(skill => {'), code.indexOf('const css = `'));
  assert.doesNotMatch(render, /sourceMark|sc-badge|t\.category/);
  assert.match(render, /tagsForSkill\(skill, currentTags\)/);
  assert.match(render, /toggleTagEditor\(skill\)/);
  assert.match(render, /toggleSkillTag\(skill, tag\)/);
  assert.match(render, /saveSkillTags\(skill\)/);
  assert.match(render, /disabled: tagBusy \|\| !canSave/);
  assert.doesNotMatch(render, /createTag\(skill\)/);
  assert.doesNotMatch(render, /sendTagMutation|requestTagAction/);
  assert.match(render, /tag\.builtin/);
  assert.match(render, /skill\.provenance\?\.modified === true/);
  assert.match(render, /installedAt/);
  assert.match(render, /safeInstallUrl\(install\?\.url\)/);
  assert.match(code, /t\.deleteTagWarning/);
  assert.equal(typeof api?.isTagCardDirty, 'function');
  const cardTag = { id: 'matt', name: 'matt', color: 'teal' };
  assert.equal(api.isTagCardDirty(cardTag, { name: 'matt', color: 'teal' }), false);
  assert.equal(api.isTagCardDirty(cardTag, { name: '马特', color: 'teal' }), true);
  assert.equal(api.isTagCardDirty(cardTag, { name: 'matt', color: 'indigo' }), true);
  assert.equal(api.isTagCardDirty({ id: 'builtin', name: '内置', color: 'blue', builtin: true }, { name: 'other', color: 'blue' }), false);
  assert.equal(api.isTagCardDirty({ id: 'builtin', name: '内置', color: 'blue', builtin: true }, { name: '内置', color: 'green' }), true);
  assert.match(code, /mutateTagCard\(tag\.id, 'update', \{ tagId: tag\.id, name, color: edit\.color \}/);
});

test('skill tag panel saves checkbox edits and new tags together only when Save is applied', () => {
  assert.equal(typeof api?.planTagSave, 'function');
  const tags = [
    { id: 'builtin', name: '内置', color: 'blue', builtin: true },
    { id: 'self', name: '自建', color: 'green' },
    { id: 'matt', name: 'matt', color: 'teal' },
    { id: 'design', name: '设计', color: 'red' },
  ];
  // No draft edits, no typed name: nothing is submitted.
  let plan = api.planTagSave({ savedIds: ['self'], draftIds: ['self', 'builtin'], tags, rawName: '' });
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, false);
  assert.equal(plan.selectionChanged, false);
  assert.deepEqual(plan.ids, ['self']);
  assert.equal(plan.name, '');
  // Checkbox-only edits stay local; built-ins never enter the submitted list.
  plan = api.planTagSave({ savedIds: ['self'], draftIds: ['builtin', 'self', 'matt', 'design'], tags, rawName: '   ' });
  assert.equal(plan.ok, true);
  assert.equal(plan.changed, true);
  assert.equal(plan.selectionChanged, true);
  assert.deepEqual(plan.ids, ['self', 'matt', 'design']);
  // Unchecking back to the saved state is not a change.
  plan = api.planTagSave({ savedIds: ['self', 'matt'], draftIds: ['matt', 'self'], tags, rawName: '' });
  assert.equal(plan.changed, false);
  // A new name is trimmed and reported alongside the pending selection.
  plan = api.planTagSave({ savedIds: ['self'], draftIds: ['self', 'matt'], tags, rawName: '  新标签  ' });
  assert.equal(plan.ok, true);
  assert.equal(plan.name, '新标签');
  assert.equal(plan.changed, true);
  assert.equal(plan.selectionChanged, true);
  assert.deepEqual(plan.ids, ['self', 'matt']);
  // Duplicate and invalid names block the whole save instead of partially saving.
  for (const rawName of ['matt', 'MATT', '自建']) {
    plan = api.planTagSave({ savedIds: ['self'], draftIds: ['matt'], tags, rawName });
    assert.equal(plan.ok, false, rawName);
    assert.equal(plan.error, 'duplicate-name', rawName);
  }
  plan = api.planTagSave({ savedIds: [], draftIds: ['self'], tags, rawName: 'x'.repeat(13) });
  assert.equal(plan.ok, false);
  assert.equal(plan.error, 'invalid-name');
  plan = api.planTagSave({ savedIds: [], draftIds: [], tags, rawName: '\u0000' });
  assert.equal(plan.ok, false);
  assert.equal(plan.error, 'invalid-name');
});

test('tag filter bar wraps, pins preset tags first, sorts the rest by usage, folds after two rows, protects preset tags, and keeps the manager header and new-tag card fixed above a scrollable list', () => {
  assert.equal(typeof api?.isProtectedTag, 'function');
  assert.equal(typeof api?.fitFilterTags, 'function');
  assert.equal(api.isProtectedTag({ id: 'self', name: '自建' }), true);
  assert.equal(api.isProtectedTag({ id: 'third-party', name: '第三方' }), true);
  assert.equal(api.isProtectedTag({ id: 'builtin', name: '内置', builtin: true }), true);
  assert.equal(api.isProtectedTag({ id: 'custom', name: '自建' }), false);
  assert.equal(api.isProtectedTag(null), false);

  const tags = [
    { id: 'self', name: '自建', usageCount: 0 },
    { id: 'a', name: 'A', usageCount: 3 },
    { id: 'b', name: 'B', usageCount: 5 },
    { id: 'c', name: 'C', usageCount: 3 },
    { id: 'd', name: 'D', usageCount: 1 },
  ];
  assert.deepEqual(api.sortTagsByUsage(tags).map(tag => tag.id), ['self', 'b', 'a', 'c', 'd']);
  const original = tags.map(tag => tag.id);
  assert.deepEqual(tags.map(tag => tag.id), original);
  const mixed = [
    { id: 'matt', name: 'matt', usageCount: 10 },
    { id: 'builtin', name: '内置', color: 'blue', builtin: true, usageCount: 0 },
    { id: 'design', name: '设计', usageCount: 5 },
    { id: 'third-party', name: '第三方', usageCount: 0 },
    { id: 'self', name: '自己的', usageCount: 0 },
    { id: 'feishu', name: '飞书', usageCount: 8 },
  ];
  assert.deepEqual(api.sortTagsByUsage(mixed).map(tag => tag.id), ['self', 'third-party', 'builtin', 'matt', 'feishu', 'design']);
  assert.deepEqual(mixed.map(tag => tag.id), ['matt', 'builtin', 'design', 'third-party', 'self', 'feishu']);
  assert.deepEqual(api.sortTagsByUsage([{ id: 'builtin', name: '内置', builtin: true }, { id: 'x', name: 'X', usageCount: 2 }, { id: 'third-party', name: '第三方', usageCount: 9 }]).map(tag => tag.id), ['third-party', 'builtin', 'x']);
  assert.deepEqual(api.sortTagsByUsage([]), []);
  assert.equal(typeof api?.filterTagLabel, 'function');
  assert.equal(api.filterTagLabel({ id: 'self', name: '自建', usageCount: 0 }), '自建 (0)');
  assert.equal(api.filterTagLabel({ id: 'third-party', name: '第三方', usageCount: 3 }), '第三方 (3)');
  assert.equal(api.filterTagLabel({ id: 'matt', name: 'matt', usageCount: 67 }), 'matt (67)');
  assert.equal(api.filterTagLabel({ id: 'new', name: '未使用' }), '未使用 (0)');
  for (const bad of [-1, 1.5, '4', NaN, Infinity, null]) {
    assert.equal(api.filterTagLabel({ id: 'x', name: 'X', usageCount: bad }), 'X (0)', String(bad));
  }
  assert.equal(api.filterTagLabel(null), ' (0)');

  assert.equal(api.wrappedRowCount([30, 30, 30], 100, 5), 1);
  assert.equal(api.wrappedRowCount([30, 30, 30], 99, 5), 2);
  const fits = { leadingWidths: [20, 20], tagWidths: [50, 50], trailingWidths: [40], toggleWidth: 60, gap: 5, maxRows: 2 };
  assert.deepEqual(plain(api.fitFilterTags({ ...fits, maxWidth: 210 })), { overflow: false, visibleCount: 2 });
  assert.deepEqual(plain(api.fitFilterTags({ ...fits, tagWidths: [50, 50, 50, 50, 50], maxWidth: 180 })), { overflow: true, visibleCount: 3 });
  assert.deepEqual(plain(api.fitFilterTags({ ...fits, tagWidths: [50], leadingWidths: [100, 100], maxWidth: 180 })), { overflow: true, visibleCount: 0 });

  const css = code.slice(code.indexOf('const css = `'), code.indexOf('if (typeof document'));
  assert.doesNotMatch(code, /\.sc-filters\{[^}]*overflow-x:auto/);
  assert.match(css, /\.sc-filters\{[^}]*flex-wrap:wrap/);
  assert.doesNotMatch(css, /\.sc-filter-tag::before/);
  assert.doesNotMatch(css, /\.sc-filter-tag\{[^}]*padding-left/);
  assert.match(code, /onChoose\('untagged'\)/);
  assert.match(code, /sortTagsByUsage\(tags\)/);
  const filterBar = code.slice(code.indexOf('function FilterBar('), code.indexOf('async function getJson('));
  assert.equal((filterBar.match(/filterTagLabel\(tag\)/g) || []).length, 2);
  assert.doesNotMatch(filterBar, /filterButton\(tag\.name|key: 'probe-' \+ tag\.id \}, tag\.name/);
  assert.match(code, /fitFilterTags\(\{ leadingWidths:/);
  assert.match(code, /ResizeObserver/);
  assert.match(code, /activeTagHidden/);
  assert.match(code, /t\.showAllTags\.replace\('\{count\}'/);

  const manager = code.slice(code.indexOf('currentTags.map(tag => {'), code.indexOf('const css = `'));
  assert.match(manager, /const protectedTag = isProtectedTag\(tag\)/);
  assert.match(manager, /const edit = tagCardEdits\[tag\.id\] \|\| \{ name: tag\.name, color: tag\.color \}/);
  assert.match(manager, /const open = tagCardOpen\[tag\.id\] === true/);
  assert.match(manager, /const dirty = isTagCardDirty\(tag, edit\)/);
  assert.match(manager, /const canSave = dirty && validName && !busy/);
  assert.match(manager, /const confirming = tagCardDeleteId === tag\.id && !protectedTag/);
  assert.match(manager, /!open && h\('div', \{ className: 'sc-tagcard-summary-row' \}/);
  assert.match(manager, /open && h\('div', \{ className: 'sc-tagcard-editor'/);
  assert.match(manager, /readOnly: tag\.builtin === true \|\| busySave/);
  assert.match(manager, /tabIndex: on \? 0 : -1, disabled: busySave \|\| undefined/);
  assert.match(manager, /e\.key in tagCardColorStepKeys/);
  assert.match(code, /const tagCardColorStepKeys = \{ ArrowRight: 1, ArrowDown: 8, ArrowLeft: -1, ArrowUp: -8 \}/);
  assert.match(manager, /role: 'radiogroup'/);
  assert.match(manager, /role: 'alertdialog'/);
  assert.match(manager, /aria-busy': busySave \|\| undefined/);
  assert.match(manager, /!protectedTag && btn\(t\.deleteTag/);
  assert.match(manager, /tag\.builtin === true \? t\.builtinLocked : t\.presetLocked/);
  assert.match(code, /if \(!tag \|\| isProtectedTag\(tag\) \|\| tagBusy/);
  assert.match(code, /function requestCloseDrawer\(\)[\s\S]*if \(dirtyTag\) \{ showManagerCloseGuard\('drawer', dirtyTag\); return; \}/);
  assert.match(code, /function requestCancelTagCard\(tag\)[\s\S]*isTagCardDirty\(tag, tagCardEdits\[tag\.id\]\)[\s\S]*setTagCardDiscardId\(tag\.id\)/);
  assert.match(css, /\.sc-tagcard-summary-row\{[^}]*min-height:68px/);
  assert.match(css, /\.sc-tagcard-edit-btn\{[^}]*border:1px solid var\(--dsw-alias-label-tertiary\)/);
  assert.match(css, /\.sc-tagcard-input\{[^}]*border:1px solid var\(--dsw-alias-label-tertiary\)/);
  assert.match(css, /\.sc-tagcard-input:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-tagcard-swatch-on\{/);
  assert.match(css, /\.sc-tagcard-swatch:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:4px;z-index:1\}/);
  assert.match(css, /\.sc-tagcard-confirm \.sc-tagcard-btn:focus,\.sc-tagcard-guard \.sc-tagcard-btn:focus\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-tagcard-btn-primary:disabled\{opacity:\.4;cursor:default\}/);
  assert.match(css, /\.sc-tagcard-palette\{display:grid;grid-template-columns:repeat\(8,24px\);gap:10px;width:max-content\}/);
  assert.match(css, /--sc-tag-danger:color-mix\(in srgb,var\(--dsw-alias-state-error-primary\) 86%,var\(--dsw-alias-label-primary\)\)/);

  const managerMarkup = code.slice(code.indexOf("tagManager && currentCatalog && h('section'"), code.indexOf('const css = `'));
  const headAt = managerMarkup.indexOf("className: 'sc-manager-head'");
  const fixedAt = managerMarkup.indexOf("className: 'sc-manager-fixed'");
  const createAt = managerMarkup.indexOf("className: 'sc-manager-create'");
  const scrollAt = managerMarkup.indexOf("className: 'sc-manager-scroll'");
  const listAt = managerMarkup.indexOf("className: 'sc-manager-list sc-tagcard-list'");
  assert.ok(headAt >= 0 && fixedAt > headAt && createAt > fixedAt && scrollAt > createAt && listAt > scrollAt);
  assert.doesNotMatch(managerMarkup.slice(headAt, fixedAt), /sc-manager-(fixed|scroll|create|list)/);
  assert.match(managerMarkup.slice(fixedAt, createAt), /tagFeedback/);
  assert.doesNotMatch(managerMarkup.slice(fixedAt, scrollAt), /sc-manager-(scroll|list)/);
  assert.match(managerMarkup, /h\('span', \{ className: 'sc-manager-create-mark', 'aria-hidden': 'true' \}, '\+'\)/);
  const createMarkup = managerMarkup.slice(createAt, scrollAt);
  const headMarkupAt = createMarkup.indexOf("className: 'sc-manager-create-head'");
  const rowMarkupAt = createMarkup.indexOf("className: 'sc-manager-create-row'");
  const colorsMarkupAt = createMarkup.indexOf("className: 'sc-manager-colors'");
  assert.ok(headMarkupAt >= 0 && rowMarkupAt > headMarkupAt && colorsMarkupAt > rowMarkupAt);
  assert.match(createMarkup.slice(rowMarkupAt, colorsMarkupAt), /sc-manager-create-input[\s\S]*sc-manager-create-submit/);
  assert.doesNotMatch(createMarkup, /sc-tag-create|sc-swatch/);
  assert.match(createMarkup, /tabIndex: managerNewTag\.color === color \? 0 : -1/);
  assert.match(createMarkup, /e\.key in colorStepKeys/);
  assert.match(createMarkup, /e\.key === 'Home'/);
  assert.match(createMarkup, /e\.key === 'End'/);
  assert.match(createMarkup, /managerColorRefs\.current\[next\]\?\.focus\(\)/);
  assert.match(code, /const colorStepKeys = \{ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 \}/);
  assert.match(code, /const managerColorRefs = React\.useRef\(\[\]\)/);
  assert.match(code, /const managerInputRef = React\.useRef\(null\)/);
  assert.match(createMarkup, /ref: managerInputRef, className: 'sc-manager-create-input'/);
  assert.match(code, /setTimeout\(\(\) => managerInputRef\.current\?\.focus\(\), 0\)/);
  assert.match(css, /\.sc-tag-manager\{[^}]*overflow:hidden/);
  assert.doesNotMatch(css, /\.sc-tag-manager\{[^}]*overflow-y:auto/);
  assert.match(css, /\.sc-manager-head\{[^}]*padding:56px 24px 14px/);
  assert.match(css, /\.sc-manager-fixed\{[^}]*flex:none;padding:16px 24px 15px;border-bottom:1px solid var\(--dsw-alias-border-l1\)/);
  assert.doesNotMatch(css, /\.sc-manager-create\{/);
  assert.match(css, /\.sc-manager-create-head\{[^}]*display:flex;align-items:center;gap:5px/);
  assert.match(css, /\.sc-manager-create-mark\{[^}]*color:var\(--dsw-alias-label-tertiary\)/);
  assert.match(css, /\.sc-manager-create-head strong\{[^}]*font-size:12px;font-weight:600;letter-spacing:\.05em;color:var\(--dsw-alias-label-secondary\)/);
  assert.match(css, /\.sc-manager-create \.sc-tag-hint\{[^}]*font-size:11px;line-height:1\.55;color:var\(--dsw-alias-label-secondary\)/);
  assert.match(css, /\.sc-manager-create-row\{[^}]*display:flex;align-items:center;gap:8px;margin-top:12px/);
  assert.match(css, /\.sc-manager-create-input\{[^}]*height:32px;padding:0 10px;font:inherit;font-size:13px/);
  assert.match(css, /\.sc-manager-create-input\{[^}]*background:var\(--dsw-alias-bg-layer-1\);border:\.5px solid var\(--dsw-alias-border-l4\)/);
  assert.match(css, /\.sc-manager-create-input::placeholder\{color:var\(--dsw-alias-label-secondary\)\}/);
  assert.match(css, /\.sc-manager-create-input:focus\{border-color:var\(--dsw-alias-state-business-primary\)\}/);
  assert.match(css, /\.sc-manager-create-input:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-manager-create-input:disabled\{opacity:\.4;cursor:default\}/);
  assert.match(css, /\.sc-manager-create-submit\{[^}]*height:32px;padding:0 14px/);
  assert.match(css, /\.sc-manager-create-submit\{[^}]*background:var\(--dsw-alias-button-ghost-active-fill\);color:var\(--dsw-alias-label-primary\)/);
  assert.match(css, /\.sc-manager-create-submit:not\(:disabled\):hover\{background:var\(--dsw-alias-button-ghost-active-hover\)\}/);
  assert.match(css, /\.sc-manager-create-submit:disabled\{opacity:\.4;cursor:default\}/);
  assert.match(css, /\.sc-manager-create-submit:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-manager-colors\{[^}]*display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:12px/);
  assert.match(css, /\.sc-manager-color\{[^}]*background:var\(--tag-c\)/);
  assert.match(css, /\.sc-manager-color:not\(:disabled\):hover\{transform:scale\(1\.12\)\}/);
  assert.match(css, /\.sc-manager-color-on\{outline:2px solid var\(--dsw-alias-label-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-manager-color:focus-visible\{outline:2px solid var\(--dsw-alias-state-business-primary\);outline-offset:2px\}/);
  assert.match(css, /\.sc-manager-color:disabled\{opacity:\.4;cursor:default\}/);
  assert.match(css, /\.sc-manager-scroll\{[^}]*flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 24px 26px/);
  assert.match(css, /@media\(max-width:440px\)\{\.sc-manager-head\{padding:56px 16px 12px\}\.sc-manager-fixed\{padding:16px 16px 15px\}\.sc-manager-scroll\{padding:10px 16px 18px\}/);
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

test('skill count and its actions stay docked above the scrolling result list', () => {
  const css = code.slice(code.indexOf('const css = `'), code.indexOf('if (typeof document'));
  const drawerStart = code.indexOf("className: 'sc-drawer'");
  const controlsIndex = code.indexOf("className: 'sc-controls'", drawerStart);
  const countbarIndex = code.indexOf("className: 'sc-countbar'", drawerStart);
  const resultsIndex = code.indexOf("className: 'sc-results'", drawerStart);
  assert.ok(drawerStart >= 0 && controlsIndex > drawerStart && countbarIndex > controlsIndex && resultsIndex > countbarIndex);
  const dock = code.slice(countbarIndex, resultsIndex);
  assert.match(dock, /className: 'sc-count'/);
  assert.match(dock, /btn\(summaryLabel, \(\) => summarizeMissing\(\)/);
  assert.match(dock, /btn\(t\.refresh, \(\) => refreshCatalog\(\)/);
  const results = code.slice(resultsIndex, code.indexOf('const css = `', resultsIndex));
  assert.doesNotMatch(results, /className: 'sc-count'/);
  assert.doesNotMatch(css, /\.sc-count\{[^}]*margin-bottom/);
  assert.match(css, /\.sc-countbar\{[^}]*flex:none[^}]*border-bottom:1px solid var\(--dsw-alias-border-l1\)/);
  assert.match(css, /\.sc-results\{[^}]*overflow-y:auto/);
  assert.match(css, /\.sc-countbar\{padding:10px 16px\}/);
});
