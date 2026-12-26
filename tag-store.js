import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';

const MAX_TAGS_BYTES = 1024 * 1024;
const MAX_TAGS = 200;
const MAX_ASSIGNMENTS = 2000;
const MAX_TAGS_PER_SKILL = 100;
const MAX_IDENTITY_LENGTH = 16384;
const MAX_TAG_NAME_LENGTH = 12;
const BUILTIN_TAG_ID = 'builtin';
const PRESET_TAG_IDS = new Set(['self', 'third-party']);
const RESERVED_TAG_IDS = new Set(['all', 'untagged', BUILTIN_TAG_ID]);
const TAG_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;

export const TAG_COLORS = Object.freeze([
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'pink', 'slate',
]);
const COLOR_SET = new Set(TAG_COLORS);
let writeQueue = Promise.resolve();

function invalid(message, status = 400, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

export function defaultTagsFile(env = process.env) {
  const configured = env.DSH_HOME?.trim();
  return join(configured || join(homedir(), '.dsh'), 'storages', 'skill-catalog', 'tags.json');
}

// The legacy file stays in place as a backup; only its path is needed for migration.
export function defaultLegacyMarksFile(env = process.env) {
  const configured = env.DSH_HOME?.trim();
  return join(configured || join(homedir(), '.dsh'), 'storages', 'skill-catalog', 'marks.json');
}

function defaultState() {
  return {
    tags: [
      { id: 'self', name: '自建', color: 'green' },
      { id: 'third-party', name: '第三方', color: 'orange' },
      { id: BUILTIN_TAG_ID, name: '内置', color: 'blue', builtin: true },
    ],
    assignments: {},
  };
}

function validIdentity(key) {
  if (typeof key !== 'string' || !key || key.length > MAX_IDENTITY_LENGTH) return false;
  try {
    const value = JSON.parse(key);
    return Array.isArray(value) && value.length === 4
      && value.every(part => part === null || typeof part === 'string');
  } catch {
    return false;
  }
}

export function normalizeTagName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_TAG_NAME_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

function sameName(left, right) {
  return left.toLowerCase() === right.toLowerCase();
}

function requireName(value) {
  const name = normalizeTagName(value);
  if (!name) throw invalid('Tag names must be 1 to 12 characters');
  return name;
}

function requireColor(value) {
  if (!COLOR_SET.has(value)) throw invalid('Invalid tag color');
  return value;
}

function requireIdentity(value) {
  if (!validIdentity(value)) throw invalid('Invalid skill identity');
  return value;
}

function requireTagId(value) {
  if (typeof value !== 'string' || !value) throw invalid('Invalid tag id');
  return value;
}

// Tolerate stale or hand-edited entries individually, but always restore exactly one
// protected built-in tag. Its name is fixed; its color remains user-configurable.
function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.version !== 1
    || !Array.isArray(raw.tags) || !raw.assignments || typeof raw.assignments !== 'object'
    || Array.isArray(raw.assignments)) {
    throw invalid('Tags file is malformed', 409);
  }
  const rawBuiltin = raw.tags.find(tag => tag && typeof tag === 'object' && tag.id === BUILTIN_TAG_ID);
  const builtin = {
    id: BUILTIN_TAG_ID,
    name: '内置',
    color: rawBuiltin && COLOR_SET.has(rawBuiltin.color) ? rawBuiltin.color : 'blue',
    builtin: true,
  };
  const tags = [];
  const ids = new Set();
  const names = new Set([builtin.name]);
  let builtinPlaced = false;
  for (const entry of raw.tags) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (entry.id === BUILTIN_TAG_ID) {
      if (!builtinPlaced) { tags.push(builtin); ids.add(builtin.id); builtinPlaced = true; }
      continue;
    }
    if (tags.length - (builtinPlaced ? 1 : 0) >= MAX_TAGS - 1) continue;
    if (typeof entry.id !== 'string' || !TAG_ID_PATTERN.test(entry.id) || RESERVED_TAG_IDS.has(entry.id) || ids.has(entry.id)) continue;
    const name = normalizeTagName(entry.name);
    if (!name || names.has(name.toLowerCase()) || !COLOR_SET.has(entry.color)) continue;
    tags.push({ id: entry.id, name, color: entry.color });
    ids.add(entry.id);
    names.add(name.toLowerCase());
  }
  if (!builtinPlaced) tags.push(builtin);
  ids.add(builtin.id);
  const assignments = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw.assignments)) {
    if (count >= MAX_ASSIGNMENTS) break;
    if (!validIdentity(key) || !Array.isArray(value)) continue;
    const selected = [];
    for (const id of value) {
      if (typeof id !== 'string' || id === BUILTIN_TAG_ID || !ids.has(id) || selected.includes(id)) continue;
      selected.push(id);
      if (selected.length >= MAX_TAGS_PER_SKILL) break;
    }
    if (selected.length) { assignments[key] = selected; count++; }
  }
  return { tags, assignments };
}

async function readState(file) {
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_TAGS_BYTES) {
    throw invalid('Tags file is not safe to update', 409);
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw invalid('Tags file is malformed', 409);
  }
  return normalizeState(parsed);
}

// Read-only migration source. Unlike the old mark store this never writes or deletes it.
async function readLegacyMarks(file) {
  if (typeof file !== 'string' || !file) return {};
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_TAGS_BYTES) return {};
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1
      || !parsed.marks || typeof parsed.marks !== 'object' || Array.isArray(parsed.marks)) return {};
    const assignments = {};
    let count = 0;
    for (const [key, value] of Object.entries(parsed.marks)) {
      if (count >= MAX_ASSIGNMENTS) break;
      if (!validIdentity(key) || (value !== 'self' && value !== 'third-party')) continue;
      assignments[key] = [value];
      count++;
    }
    return assignments;
  } catch {
    return {};
  }
}

async function writeState(file, state) {
  if (typeof file !== 'string' || !file) throw invalid('Invalid tags path');
  const directory = dirname(file);
  await mkdir(directory, { recursive: true });
  const directoryInfo = await lstat(directory);
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
    throw invalid('Tags directory is not safe to update', 409);
  }
  const payload = JSON.stringify({ version: 1, tags: state.tags, assignments: state.assignments }, null, 2) + '\n';
  if (Buffer.byteLength(payload, 'utf8') > MAX_TAGS_BYTES) throw invalid('Tags file is too large', 409);
  const temporary = join(directory, `.${basename(file)}.${process.pid}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temporary, 'wx', 0o600);
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporary, file);
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function enqueue(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

async function initialState(file, legacyMarksFile) {
  const state = await readState(file);
  if (state) return state;
  const initial = defaultState();
  const legacy = await readLegacyMarks(legacyMarksFile);
  if (Object.keys(legacy).length) initial.assignments = legacy;
  return initial;
}

export function readTags(file = defaultTagsFile(), legacyMarksFile = defaultLegacyMarksFile()) {
  return enqueue(async () => {
    let state;
    try {
      state = await initialState(file, legacyMarksFile);
    } catch {
      return defaultState();
    }
    if (Object.keys(state.assignments).length) {
      let exists = false;
      try { exists = (await lstat(file)).isFile(); } catch {}
      // Persist the one-time migration only when tags.json did not exist. A malformed
      // tags file already failed above and is never overwritten by migration.
      if (!exists) await writeState(file, state).catch(() => {});
    }
    return state;
  });
}

function mutate(file, legacyMarksFile, change) {
  if (typeof file !== 'string' || !file) return Promise.reject(invalid('Invalid tags path'));
  return enqueue(async () => {
    const current = await initialState(file, legacyMarksFile);
    const next = change(current);
    await writeState(file, next);
    return next;
  });
}

export async function addTag({ name, color, identity }, file = defaultTagsFile(), legacyMarksFile = defaultLegacyMarksFile()) {
  const tagName = requireName(name);
  requireColor(color);
  const hasIdentity = identity !== undefined && identity !== null;
  if (hasIdentity) requireIdentity(identity);
  return mutate(file, legacyMarksFile, state => {
    if (state.tags.length >= MAX_TAGS) throw invalid('Too many tags', 409);
    if (state.tags.some(tag => sameName(tag.name, tagName))) throw invalid('A tag with this name already exists', 409, 'duplicate-name');
    const assigned = hasIdentity ? state.assignments[identity] || [] : [];
    if (hasIdentity && assigned.length >= MAX_TAGS_PER_SKILL) throw invalid('Too many tags on this skill', 409);
    const id = randomUUID();
    return {
      tags: [...state.tags, { id, name: tagName, color }],
      assignments: hasIdentity ? { ...state.assignments, [identity]: [...assigned, id] } : state.assignments,
    };
  });
}

export async function updateTag(id, { name, color }, file = defaultTagsFile(), legacyMarksFile = defaultLegacyMarksFile()) {
  requireTagId(id);
  requireColor(color);
  const requestedName = name === undefined ? undefined : requireName(name);
  return mutate(file, legacyMarksFile, state => {
    const current = state.tags.find(tag => tag.id === id);
    if (!current) throw invalid('Tag not found', 404, 'tag-not-found');
    let nextName = current.name;
    if (requestedName !== undefined) {
      if (current.builtin) {
        if (requestedName !== current.name) throw invalid('The built-in tag cannot be renamed', 400, 'builtin-tag');
      } else {
        if (state.tags.some(tag => tag.id !== id && sameName(tag.name, requestedName))) {
          throw invalid('A tag with this name already exists', 409, 'duplicate-name');
        }
        nextName = requestedName;
      }
    }
    return {
      tags: state.tags.map(tag => tag.id === id ? { ...tag, name: nextName, color } : tag),
      assignments: state.assignments,
    };
  });
}

export async function deleteTag(id, file = defaultTagsFile(), legacyMarksFile = defaultLegacyMarksFile()) {
  requireTagId(id);
  return mutate(file, legacyMarksFile, state => {
    const target = state.tags.find(tag => tag.id === id);
    if (!target) throw invalid('Tag not found', 404, 'tag-not-found');
    if (target.builtin) throw invalid('The built-in tag cannot be deleted', 400, 'builtin-tag');
    if (PRESET_TAG_IDS.has(target.id)) throw invalid('Preset tags cannot be deleted', 400, 'preset-tag');
    const assignments = {};
    for (const [key, ids] of Object.entries(state.assignments)) {
      const remaining = ids.filter(tagId => tagId !== id);
      if (remaining.length) assignments[key] = remaining;
    }
    return { tags: state.tags.filter(tag => tag.id !== id), assignments };
  });
}

export async function setSkillTags(identity, tagIds, file = defaultTagsFile(), legacyMarksFile = defaultLegacyMarksFile()) {
  requireIdentity(identity);
  if (!Array.isArray(tagIds) || tagIds.some(id => typeof id !== 'string' || id === BUILTIN_TAG_ID)) {
    throw invalid('Invalid tag selection');
  }
  const unique = [...new Set(tagIds)];
  if (unique.length > MAX_TAGS_PER_SKILL) throw invalid('Too many tags on this skill', 409);
  return mutate(file, legacyMarksFile, state => {
    const available = new Map(state.tags.map(tag => [tag.id, tag]));
    if (unique.some(id => !available.has(id) || available.get(id).builtin)) {
      throw invalid('Unknown tag', 400, 'tag-not-found');
    }
    const assignments = { ...state.assignments };
    if (unique.length) assignments[identity] = unique;
    else delete assignments[identity];
    if (Object.keys(assignments).length > MAX_ASSIGNMENTS) throw invalid('Too many tag assignments', 409);
    return { tags: state.tags, assignments };
  });
}
