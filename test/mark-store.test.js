import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultMarksFile, normalizeMarks, readMarks, setMark } from '../mark-store.js';

const key = name => JSON.stringify(['filesystem', 'user-dsh', 'C:\\skills\\' + name, name]);
const withTemp = async run => {
  const root = await mkdtemp(join(tmpdir(), 'skill-catalog-marks-'));
  try { await run(root); } finally { await rm(root, { recursive: true, force: true }); }
};

test('default marks path lives under DSH_HOME storages', () => {
  assert.equal(defaultMarksFile({ DSH_HOME: 'D:\\custom-dsh' }), join('D:\\custom-dsh', 'storages', 'skill-catalog', 'marks.json'));
  assert.match(defaultMarksFile({}).replaceAll('\\', '/'), /\/\.dsh\/storages\/skill-catalog\/marks\.json$/);
});

test('normalizeMarks accepts only well-formed identities and manual source marks', () => {
  assert.deepEqual(normalizeMarks({
    [key('self')]: 'self', [key('third')]: 'third-party',
    bad: 'self', [JSON.stringify(['only', 'three', 'parts'])]: 'self',
    [JSON.stringify(['filesystem', 'user-dsh', null, 'x', 'extra'])]: 'self',
    [JSON.stringify([1, 'a', null, 'x'])]: 'self', [key('bad-value')]: 'admin'
  }), { [key('self')]: 'self', [key('third')]: 'third-party' });
  assert.deepEqual(normalizeMarks(null), {});
  assert.deepEqual(normalizeMarks([]), {});
  const tooMany = Object.fromEntries(Array.from({ length: 2100 }, (_, index) => [key(`skill-${index}`), 'self']));
  assert.equal(Object.keys(normalizeMarks(tooMany)).length, 2000);
});

test('setMark writes versioned JSON atomically, survives concurrent updates, and can clear a mark', async () => {
  await withTemp(async root => {
    const file = join(root, 'nested', 'marks.json');
    const updates = Array.from({ length: 12 }, (_, index) => setMark(key(`skill-${index}`), index % 2 ? 'third-party' : 'self', file));
    await Promise.all(updates);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.version, 1);
    assert.equal(Object.keys(saved.marks).length, 12);
    assert.equal((await readMarks(file))[key('skill-1')], 'third-party');
    await setMark(key('skill-0'), 'third-party', file);
    assert.equal((await readMarks(file))[key('skill-0')], 'third-party');
    await setMark(key('skill-0'), '', file);
    assert.equal((await readMarks(file))[key('skill-0')], undefined);
    assert.equal(Object.keys(await readMarks(file)).length, 11);
  });
});

test('invalid writes fail without creating the marks file', async () => {
  await withTemp(async root => {
    const file = join(root, 'marks.json');
    await assert.rejects(() => setMark('not-json', 'self', file), /identity/i);
    await assert.rejects(() => setMark(key('demo'), 'admin', file), /mark/i);
    await assert.rejects(() => setMark(key('demo'), 'self', ''), /path/i);
    await assert.rejects(() => readFile(file, 'utf8'), error => error.code === 'ENOENT');
  });
});

test('malformed, oversized or non-file mark stores fail closed on write and read as empty', async () => {
  await withTemp(async root => {
    const malformed = join(root, 'malformed.json');
    await writeFile(malformed, '{not json');
    assert.deepEqual(await readMarks(malformed), {});
    await assert.rejects(() => setMark(key('demo'), 'self', malformed), error => error.status === 409 && /malformed/i.test(error.message));
    const wrongShape = join(root, 'wrong-shape.json');
    await writeFile(wrongShape, JSON.stringify({ version: 2, marks: {} }));
    await assert.rejects(() => setMark(key('demo'), 'self', wrongShape), error => error.status === 409);
    const oversized = join(root, 'oversized.json');
    await writeFile(oversized, 'x'.repeat(1024 * 1024 + 1));
    assert.deepEqual(await readMarks(oversized), {});
    await assert.rejects(() => setMark(key('demo'), 'self', oversized), error => error.status === 409);
    const directory = join(root, 'directory.json');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(directory);
    await assert.rejects(() => setMark(key('demo'), 'self', directory), error => error.status === 409);
  });
});

test('setMark enforces the maximum number of marks', async () => {
  await withTemp(async root => {
    const file = join(root, 'marks.json');
    const marks = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [key(`skill-${index}`), 'self']));
    await writeFile(file, JSON.stringify({ version: 1, marks }));
    await assert.rejects(() => setMark(key('one-more'), 'self', file), error => error.status === 409 && /too many/i.test(error.message));
    assert.equal(Object.keys(await readMarks(file)).length, 2000);
  });
});
