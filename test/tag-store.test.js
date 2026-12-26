import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TAG_COLORS, addTag, defaultLegacyMarksFile, defaultTagsFile, deleteTag, normalizeTagName,
  readTags, setSkillTags, updateTag,
} from '../tag-store.js';

const key = name => JSON.stringify(['filesystem', 'user-dsh', 'C:\\skills\\' + name, name]);
const TMP = fileURLToPath(new URL('../.tmp/', import.meta.url));
const withTemp = async run => {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(join(TMP, 'tag-store-'));
  try { await run(root, join(root, 'tags.json'), join(root, 'marks.json')); }
  finally { await rm(root, { recursive: true, force: true }); }
};

test('default tags path lives under DSH_HOME storages and the palette has 16 distinct colors', () => {
  assert.equal(defaultTagsFile({ DSH_HOME: 'D:\\custom-dsh' }), join('D:\\custom-dsh', 'storages', 'skill-catalog', 'tags.json'));
  assert.match(defaultTagsFile({}).replaceAll('\\', '/'), /\/\.dsh\/storages\/skill-catalog\/tags\.json$/);
  assert.match(defaultLegacyMarksFile({}).replaceAll('\\', '/'), /\/\.dsh\/storages\/skill-catalog\/marks\.json$/);
  assert.equal(TAG_COLORS.length, 16);
  assert.equal(new Set(TAG_COLORS).size, 16);
});

test('tag names trim whitespace, allow 1 to 12 Unicode characters and reject control characters', () => {
  assert.equal(normalizeTagName('  常用工具  '), '常用工具');
  assert.equal(normalizeTagName('一二三四五六七八九十甲乙'), '一二三四五六七八九十甲乙');
  assert.equal(normalizeTagName('一二三四五六七八九十甲乙丙'), null);
  assert.equal(normalizeTagName('😀'.repeat(12)), '😀'.repeat(12));
  assert.equal(normalizeTagName('😀'.repeat(13)), null);
  assert.equal(normalizeTagName('   '), null);
  assert.equal(normalizeTagName('a\nb'), null);
  assert.equal(normalizeTagName('a\u0000b'), null);
  assert.equal(normalizeTagName(null), null);
});

test('missing tags file exposes three defaults without writing until needed', async () => {
  await withTemp(async (_root, file, legacy) => {
    const state = await readTags(file, legacy);
    assert.deepEqual(state.tags, [
      { id: 'self', name: '自建', color: 'green' },
      { id: 'third-party', name: '第三方', color: 'orange' },
      { id: 'builtin', name: '内置', color: 'blue', builtin: true },
    ]);
    assert.deepEqual(state.assignments, {});
    await assert.rejects(() => readFile(file, 'utf8'), error => error.code === 'ENOENT');
  });
});

test('legacy marks migrate once into defaults, the old file stays untouched, and tags.json wins afterwards', async () => {
  await withTemp(async (_root, file, legacy) => {
    const old = {
      version: 1,
      marks: {
        [key('mine')]: 'self',
        [key('theirs')]: 'third-party',
        [key('bad-value')]: 'admin',
        bad: 'self',
      },
    };
    const original = JSON.stringify(old, null, 2) + '\n';
    await writeFile(legacy, original);
    const migrated = await readTags(file, legacy);
    assert.deepEqual(migrated.assignments, {
      [key('mine')]: ['self'],
      [key('theirs')]: ['third-party'],
    });
    assert.equal(migrated.tags.length, 3);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.version, 1);
    assert.deepEqual(saved.assignments, migrated.assignments);
    assert.equal(saved.tags.find(tag => tag.id === 'builtin').builtin, true);
    assert.equal(await readFile(legacy, 'utf8'), original);

    await writeFile(legacy, JSON.stringify({ version: 1, marks: { [key('later')]: 'self' } }));
    const again = await readTags(file, legacy);
    assert.deepEqual(again.assignments, {
      [key('mine')]: ['self'],
      [key('theirs')]: ['third-party'],
    });
    assert.equal(Object.hasOwn(again.assignments, key('later')), false);
  });
});

test('malformed or unsafe tags files are never overwritten or treated as missing for migration', async () => {
  await withTemp(async (root, file, legacy) => {
    await writeFile(legacy, JSON.stringify({ version: 1, marks: { [key('mine')]: 'self' } }));
    await writeFile(file, '{not json');
    const fallback = await readTags(file, legacy);
    assert.equal(fallback.tags.length, 3);
    assert.deepEqual(fallback.assignments, {});
    await assert.rejects(() => addTag({ name: '常用', color: 'red', identity: key('a') }, file, legacy), error => error.status === 409 && /malformed/i.test(error.message));
    assert.equal(await readFile(file, 'utf8'), '{not json');

    await writeFile(file, JSON.stringify({ version: 2, tags: [], assignments: {} }));
    await assert.rejects(() => updateTag('self', { color: 'red' }, file, legacy), error => error.status === 409);

    const oversized = join(root, 'oversized.json');
    await writeFile(oversized, 'x'.repeat(1024 * 1024 + 1));
    assert.equal((await readTags(oversized, legacy)).tags.length, 3);
    await assert.rejects(() => addTag({ name: '常用', color: 'red', identity: key('a') }, oversized, legacy), error => error.status === 409);

    const directory = join(root, 'directory.json');
    await mkdir(directory);
    await assert.rejects(() => addTag({ name: '常用', color: 'red', identity: key('a') }, directory, legacy), error => error.status === 409);
  });
});

test('create, rename, recolor, assign and delete update the shared library and all affected skills', async () => {
  await withTemp(async (_root, file, legacy) => {
    const first = key('first');
    const second = key('second');
    const created = await addTag({ name: ' 常用 ', color: 'red', identity: first }, file, legacy);
    const custom = created.tags.find(tag => tag.name === '常用');
    assert.ok(custom?.id);
    assert.deepEqual(created.assignments, { [first]: [custom.id] });

    const renamed = await updateTag(custom.id, { name: '常用工具', color: 'teal' }, file, legacy);
    assert.deepEqual(renamed.tags.find(tag => tag.id === custom.id), { id: custom.id, name: '常用工具', color: 'teal' });

    const multi = await setSkillTags(first, ['self', custom.id, 'third-party'], file, legacy);
    assert.deepEqual(multi.assignments[first], ['self', custom.id, 'third-party']);
    const copied = await setSkillTags(second, [custom.id], file, legacy);
    assert.deepEqual(copied.assignments[second], [custom.id]);
    const cleared = await setSkillTags(second, [], file, legacy);
    assert.equal(Object.hasOwn(cleared.assignments, second), false);
    await setSkillTags(second, [custom.id], file, legacy);

    const removed = await deleteTag(custom.id, file, legacy);
    assert.equal(removed.tags.some(tag => tag.id === custom.id), false);
    assert.deepEqual(removed.assignments[first], ['self', 'third-party']);
    assert.equal(Object.hasOwn(removed.assignments, second), false);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved, { version: 1, tags: removed.tags, assignments: removed.assignments });
  });
});

test('invalid names, duplicate names, bad colors, unknown tags and built-in protections are rejected', async () => {
  await withTemp(async (root, file, legacy) => {
    const identity = key('demo');
    await assert.rejects(() => addTag({ name: ' ', color: 'red', identity }, file, legacy), /names/i);
    await assert.rejects(() => addTag({ name: '十三'.repeat(7), color: 'red', identity }, file, legacy), /names/i);
    await assert.rejects(() => addTag({ name: '常用', color: 'rainbow', identity }, file, legacy), /color/i);
    await assert.rejects(() => addTag({ name: '常用', color: 'red', identity: 'bad' }, file, legacy), /identity/i);
    await assert.rejects(() => readFile(file, 'utf8'), error => error.code === 'ENOENT');

    const created = await addTag({ name: 'Common', color: 'pink', identity }, file, legacy);
    const id = created.tags.find(tag => tag.name === 'Common').id;
    await assert.rejects(() => addTag({ name: ' common ', color: 'blue', identity }, file, legacy), error => error.code === 'duplicate-name');
    await assert.rejects(() => addTag({ name: '内置', color: 'blue', identity }, file, legacy), error => error.code === 'duplicate-name');
    const other = await addTag({ name: 'Other', color: 'blue', identity }, file, legacy);
    const otherId = other.tags.find(tag => tag.name === 'Other').id;
    await assert.rejects(() => updateTag(otherId, { name: 'COMMON', color: 'blue' }, file, legacy), error => error.code === 'duplicate-name');
    await assert.rejects(() => updateTag(id, { name: '改名', color: 'nope' }, file, legacy), /color/i);
    await assert.rejects(() => updateTag('missing', { name: '改名', color: 'red' }, file, legacy), error => error.status === 404);
    await assert.rejects(() => setSkillTags(identity, ['missing'], file, legacy), error => error.code === 'tag-not-found');
    await assert.rejects(() => setSkillTags(identity, ['builtin'], file, legacy), /selection/i);
    await assert.rejects(() => setSkillTags('bad', [], file, legacy), /identity/i);
    await assert.rejects(() => deleteTag('missing', file, legacy), error => error.status === 404);

    await assert.rejects(() => updateTag('builtin', { name: '改名', color: 'pink' }, file, legacy), error => error.code === 'builtin-tag');
    await assert.rejects(() => deleteTag('builtin', file, legacy), error => error.code === 'builtin-tag');
    for (const id of ['self', 'third-party']) {
      await assert.rejects(() => deleteTag(id, file, legacy), error => error.code === 'preset-tag');
    }
    const renamedPreset = await updateTag('self', { name: '我的', color: 'teal' }, file, legacy);
    assert.equal(renamedPreset.tags.find(tag => tag.id === 'self').name, '我的');
    assert.equal(renamedPreset.tags.find(tag => tag.id === 'self').color, 'teal');
    assert.ok(renamedPreset.tags.find(tag => tag.id === 'third-party'));
    const recolored = await updateTag('builtin', { name: '内置', color: 'pink' }, file, legacy);
    assert.deepEqual(recolored.tags.find(tag => tag.id === 'builtin'), { id: 'builtin', name: '内置', color: 'pink', builtin: true });
    const reloaded = await readTags(file, legacy);
    assert.equal(reloaded.tags.find(tag => tag.id === 'builtin').color, 'pink');
  });
});

test('a tag can be created in the library without assigning it to any skill', async () => {
  await withTemp(async (_root, file, legacy) => {
    const created = await addTag({ name: ' 待用 ', color: 'cyan' }, file, legacy);
    const tag = created.tags.find(item => item.name === '待用');
    assert.ok(tag?.id);
    assert.equal(tag.color, 'cyan');
    assert.deepEqual(created.assignments, {});
    const loaded = await readTags(file, legacy);
    assert.equal(loaded.tags.some(item => item.id === tag.id), true);
    assert.deepEqual(loaded.assignments, {});
    await assert.rejects(() => addTag({ name: '坏', color: 'red', identity: '' }, file, legacy), /identity/i);
    await assert.rejects(() => addTag({ name: '待用', color: 'pink' }, file, legacy), error => error.code === 'duplicate-name');
  });
});

test('stale or hand-edited tag files skip invalid entries while keeping one protected built-in tag', async () => {
  await withTemp(async (_root, file, legacy) => {
    await writeFile(file, JSON.stringify({
      version: 1,
      tags: [
        { id: 'all', name: '保留字', color: 'red' },
        { id: 'bad id', name: '空格', color: 'red' },
        { id: 'custom', name: '内置', color: 'red' },
        { id: 'good', name: '好用', color: 'violet' },
        { id: 'good', name: '重复编号', color: 'red' },
        { id: 'dup-name', name: '好用', color: 'blue' },
        { id: 'bad-color', name: '怪色', color: 'rainbow' },
        { id: 'builtin', name: '被改名', color: 'yellow', builtin: false },
      ],
      assignments: {
        [key('a')]: ['good', 'builtin', 'good', 'missing', 'all'],
        [key('b')]: ['builtin'],
        bad: ['good'],
      },
    }));
    const state = await readTags(file, legacy);
    assert.deepEqual(state.tags, [
      { id: 'good', name: '好用', color: 'violet' },
      { id: 'builtin', name: '内置', color: 'yellow', builtin: true },
    ]);
    assert.deepEqual(state.assignments, { [key('a')]: ['good'] });
  });
});

test('concurrent tag creations are serialized and each name can be used only once', async () => {
  await withTemp(async (_root, file, legacy) => {
    const updates = Array.from({ length: 12 }, (_, index) => addTag({
      name: `标签${index}`, color: TAG_COLORS[index % TAG_COLORS.length], identity: key(`skill-${index}`),
    }, file, legacy));
    await Promise.all(updates);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.tags.length, 15);
    assert.equal(Object.keys(saved.assignments).length, 12);
    const duplicate = await Promise.allSettled([
      addTag({ name: '同名', color: 'red', identity: key('x') }, file, legacy),
      addTag({ name: '同名', color: 'blue', identity: key('y') }, file, legacy),
    ]);
    assert.deepEqual(duplicate.map(result => result.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(duplicate.find(result => result.status === 'rejected').reason.code, 'duplicate-name');
  });
});

test('tag, per-skill and assignment limits fail closed without writing', async () => {
  await withTemp(async (_root, file, legacy) => {
    const tags = [
      { id: 'self', name: '自建', color: 'green' },
      { id: 'third-party', name: '第三方', color: 'orange' },
      { id: 'builtin', name: '内置', color: 'blue', builtin: true },
      ...Array.from({ length: 197 }, (_, index) => ({ id: `tag-${index}`, name: `标签${index}`, color: 'red' })),
    ];
    await writeFile(file, JSON.stringify({ version: 1, tags, assignments: {} }));
    await assert.rejects(() => addTag({ name: '再多一个', color: 'red', identity: key('a') }, file, legacy), error => error.status === 409 && /too many tags/i.test(error.message));
    assert.equal(JSON.parse(await readFile(file, 'utf8')).tags.length, 200);

    const assignments = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [key(`skill-${index}`), ['self']]));
    await writeFile(file, JSON.stringify({ version: 1, tags: tags.slice(0, 3), assignments }));
    await assert.rejects(() => setSkillTags(key('one-more'), ['self'], file, legacy), error => error.status === 409 && /too many tag assignments/i.test(error.message));
    assert.equal(Object.keys(JSON.parse(await readFile(file, 'utf8')).assignments).length, 2000);
  });
});
