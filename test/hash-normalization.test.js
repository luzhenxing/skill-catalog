import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashSkillDirectory, hashSkillWellKnown } from '../index.js';

const TMP = fileURLToPath(new URL('../.tmp/', import.meta.url));

test('GitHub folder hashes ignore Windows CRLF line endings while well-known digests keep raw bytes', async () => {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(join(TMP, 'hash-normalization-'));
  try {
    await writeFile(join(root, 'SKILL.md'), 'hello\n');
    const lfHash = await hashSkillDirectory(root);
    assert.equal(lfHash, '456850a02c40a8f6f5c712a17f7a0af65b0e9a79');
    const lfDigest = await hashSkillWellKnown(root);

    await writeFile(join(root, 'SKILL.md'), 'hello\r\n');
    assert.equal(await hashSkillDirectory(root), lfHash, 'CRLF-only checkout is not a Git tree modification');
    assert.notEqual(await hashSkillWellKnown(root), lfDigest, 'well-known framing hashes exact file bytes');

    await writeFile(join(root, 'SKILL.md'), 'hello\rworld\n');
    assert.notEqual(await hashSkillDirectory(root), lfHash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('GitHub folder hashes keep NUL-containing binary bytes unchanged', async () => {
  await mkdir(TMP, { recursive: true });
  const root = await mkdtemp(join(TMP, 'hash-normalization-binary-'));
  try {
    await writeFile(join(root, 'SKILL.md'), 'asset');
    const binaryCrlf = Buffer.from([0, 13, 10, 1]);
    await writeFile(join(root, 'asset.bin'), binaryCrlf);
    const crlfHash = await hashSkillDirectory(root);
    await writeFile(join(root, 'asset.bin'), Buffer.from([0, 10, 1]));
    assert.notEqual(await hashSkillDirectory(root), crlfHash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
