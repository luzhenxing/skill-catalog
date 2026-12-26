import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defaultSummariesFile,
  displaySummary,
  refreshSummaries,
  validateSummaryEntries,
} from '../bilingual.js';

const skill = (overrides = {}) => ({
  name: 'example-skill',
  description: 'An English description.',
  whenToUse: 'Use when the user asks.',
  ...overrides
});
// Tests use a small committed fixture, never the machine's local summaries.
const fixture = fileURLToPath(new URL('./fixtures/summaries.json', import.meta.url));
const localSummaries = JSON.parse(readFileSync(fixture, 'utf8'));
refreshSummaries(fixture);
const tdd = localSummaries.find(entry => entry.name === 'test-driven-development');

test('Chinese is the default display language when explicit Chinese metadata exists', () => {
  const input = skill({ translations: { zh: { description: '中文说明。', whenToUse: '适用场景。' } } });
  assert.deepEqual(displaySummary(input), {
    brief: '中文说明。', description: '中文说明。', whenToUse: '适用场景。', translated: true, note: ''
  });
  assert.equal(input.description, 'An English description.');
});

test('an explicit brief is kept separate from the detailed Chinese description', () => {
  const input = skill({ translations: { zh: { brief: '一句话简介。', description: '中文说明。', whenToUse: '适用场景。' } } });
  assert.deepEqual(displaySummary(input), {
    brief: '一句话简介。', description: '中文说明。', whenToUse: '适用场景。', translated: true, note: ''
  });
});

test('English language requests original fields even if Chinese metadata exists', () => {
  const input = skill({ translations: { zh: { brief: '一句话简介。', description: '中文说明。', whenToUse: '适用场景。' } } });
  assert.deepEqual(displaySummary(input, 'en'), {
    brief: 'An English description.', description: 'An English description.', whenToUse: 'Use when the user asks.', translated: false, note: ''
  });
});

test('missing Chinese metadata retains English and clearly explains fallback', () => {
  assert.deepEqual(displaySummary(skill()), {
    brief: 'An English description.', description: 'An English description.', whenToUse: 'Use when the user asks.', translated: false, note: '暂无中文翻译'
  });
});

test('partial or empty Chinese metadata never fabricates the missing translation', () => {
  const input = skill({ translations: { zh: { description: '中文说明。', whenToUse: '  ' } } });
  assert.deepEqual(displaySummary(input), {
    brief: '中文说明。', description: '中文说明。', whenToUse: 'Use when the user asks.', translated: true, note: '部分内容暂无中文翻译'
  });
});

test('no whenToUse in the source does not require a fabricated one', () => {
  const input = skill({ whenToUse: undefined, translations: { zh: { description: '中文说明。' } } });
  assert.deepEqual(displaySummary(input), {
    brief: '中文说明。', description: '中文说明。', whenToUse: undefined, translated: true, note: ''
  });
});

test('Chinese source is already localized without requiring a translation', () => {
  const input = skill({ description: '这是技能说明。', whenToUse: '适用于查询文档。' });
  assert.deepEqual(displaySummary(input), {
    brief: '这是技能说明。', description: '这是技能说明。', whenToUse: '适用于查询文档。', translated: false, note: ''
  });
});

test('English display does not pretend a Chinese source has an English summary', () => {
  const input = skill({ description: '这是技能说明。', whenToUse: undefined });
  assert.deepEqual(displaySummary(input, 'en'), {
    brief: '这是技能说明。', description: '这是技能说明。', whenToUse: undefined, translated: false, note: '暂无英文摘要'
  });
});

test('an isolated Chinese keyword in long English text is not Chinese localization', () => {
  const input = skill({
    description: 'Use when the user asks about 查询 or needs an explanation of the document retrieval workflow.',
    whenToUse: 'Use when the context contains a few Chinese characters such as 中文, but the explanation is otherwise in English.'
  });
  assert.equal(displaySummary(input).note, '暂无中文翻译');
  assert.equal(displaySummary(input, 'en').note, '');
});

test('Chinese technical summary with many Latin product names gets English fallback notice', () => {
  const input = skill({ description: '使用 Node.js、React、Vue、TypeScript 开发插件时，优先检查现有接口。', whenToUse: undefined });
  assert.equal(displaySummary(input, 'en').note, '暂无英文摘要');
  assert.equal(displaySummary(input, 'zh').note, '');
});

test('language is evaluated field-by-field for mixed source summaries', () => {
  const input = skill({ description: '这是技能说明。', whenToUse: 'Use for file discovery.' });
  assert.deepEqual(displaySummary(input), {
    brief: '这是技能说明。', description: '这是技能说明。', whenToUse: 'Use for file discovery.', translated: false, note: '部分内容暂无中文翻译'
  });
});

test('explicitly localized fields are accepted even when technical English terms dominate', () => {
  const input = skill({ translations: { zh: { description: '用于 Node.js, React, Vue, TypeScript 的开发。', whenToUse: '适用于 React.js 组件开发。' } } });
  assert.deepEqual(displaySummary(input), {
    brief: '用于 Node.js, React, Vue, TypeScript 的开发。',
    description: '用于 Node.js, React, Vue, TypeScript 的开发。',
    whenToUse: '适用于 React.js 组件开发。', translated: true, note: ''
  });
});

test('a local Chinese brief and detailed description match both skill name and exact source', () => {
  const known = skill({ name: 'test-driven-development', description: tdd.source, whenToUse: undefined });
  const result = displaySummary(known);
  assert.equal(result.brief, tdd.brief);
  assert.equal(result.description, tdd.zh);
  assert.match(result.brief, /测试/);
  assert.ok(result.brief.length < result.description.length);
  assert.equal(result.translated, true);
  assert.equal(result.note, '');
  assert.equal(known.description, tdd.source);
});

test('local summary rejects same name after its source description changes', () => {
  const changed = skill({ name: 'test-driven-development', description: 'Now run all tests after writing code.', whenToUse: undefined });
  assert.deepEqual(displaySummary(changed), {
    brief: 'Now run all tests after writing code.', description: 'Now run all tests after writing code.', whenToUse: undefined,
    translated: false, note: '暂无中文翻译'
  });
});

test('local summary matches the same source when only surrounding whitespace or line endings differ', () => {
  const known = skill({
    name: 'test-driven-development',
    description: `\r\n${tdd.source.replace(/\n/g, '\r\n')}\r\n`,
    whenToUse: undefined
  });
  const result = displaySummary(known);
  assert.equal(result.brief, tdd.brief);
  assert.equal(result.description, tdd.zh);
  assert.equal(result.translated, true);
  assert.equal(result.note, '');
});

test('local summary never replaces an explicit translation supplied by the Skill provider', () => {
  const input = skill({
    name: 'test-driven-development',
    description: tdd.source,
    whenToUse: undefined,
    translations: { zh: { description: '提供者自己的中文摘要。' } }
  });
  assert.deepEqual(displaySummary(input), {
    brief: tdd.brief, description: '提供者自己的中文摘要。', whenToUse: undefined, translated: true, note: ''
  });
});

test('provider brief and when-to-use take precedence over local summaries', () => {
  const input = skill({
    name: 'test-driven-development',
    description: tdd.source,
    whenToUse: undefined,
    translations: { zh: { brief: '提供者的一句话简介。', description: '提供者的详细介绍。', whenToUse: '提供者的适用场景。' } }
  });
  assert.deepEqual(displaySummary(input), {
    brief: '提供者的一句话简介。',
    description: '提供者的详细介绍。',
    whenToUse: '提供者的适用场景。', translated: true, note: ''
  });
});

test('summary fixture has unique names and valid concise Chinese entries', () => {
  assert.equal(localSummaries.length, 2);
  const entries = validateSummaryEntries(localSummaries);
  assert.deepEqual([...entries.keys()], ['test-driven-development', 'lark-whiteboard']);
  for (const entry of localSummaries) {
    assert.ok(entry.source && entry.source.trim() === entry.source, `${entry.name}: source`);
    assert.ok(entry.brief && entry.brief.trim() === entry.brief, `${entry.name}: brief`);
    assert.ok(entry.zh && entry.zh.trim() === entry.zh, `${entry.name}: zh`);
    assert.ok([...entry.brief].length <= 48, `${entry.name}: brief should stay concise`);
  }
  assert.throws(() => validateSummaryEntries([...localSummaries, localSummaries[0]]), /Invalid local summary entry/);
});

test('default summaries path lives in the DSH data directory', () => {
  assert.equal(
    defaultSummariesFile({ DSH_HOME: 'D:\\dsh-data' }),
    join('D:\\dsh-data', 'storages', 'skill-catalog', 'summaries.json'),
  );
  assert.equal(
    defaultSummariesFile({}),
    join(homedir(), '.dsh', 'storages', 'skill-catalog', 'summaries.json'),
  );
});

test('a missing summaries file is treated as no local summaries', () => {
  const missing = fileURLToPath(new URL('./fixtures/missing-summaries.json', import.meta.url));
  assert.deepEqual(refreshSummaries(missing), []);
  const result = displaySummary(skill({ name: 'test-driven-development', description: tdd.source, whenToUse: undefined }));
  assert.equal(result.translated, false);
  assert.equal(result.note, '暂无中文翻译');
  assert.equal(result.description, tdd.source);
  assert.equal(refreshSummaries(fixture).length, localSummaries.length);
});
