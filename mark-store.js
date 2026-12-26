import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { homedir } from 'node:os';

const MAX_MARKS_BYTES = 1024 * 1024;
const MAX_MARK_ENTRIES = 2000;
const MAX_IDENTITY_LENGTH = 16384;
const VALID_MARKS = new Set(['self', 'third-party']);
let writeQueue = Promise.resolve();

function invalid(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function defaultMarksFile(env = process.env) {
  const configured = env.DSH_HOME?.trim();
  return join(configured || join(homedir(), '.dsh'), 'storages', 'skill-catalog', 'marks.json');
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

export function normalizeMarks(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries = [];
  for (const [key, value] of Object.entries(raw)) {
    if (entries.length >= MAX_MARK_ENTRIES) break;
    if (validIdentity(key) && VALID_MARKS.has(value)) entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}

async function readForUpdate(file) {
  let info;
  try {
    info = await lstat(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return {};
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_MARKS_BYTES) {
    throw invalid('Source marks file is not safe to update', 409);
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw invalid('Source marks file is malformed', 409);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1
    || !parsed.marks || typeof parsed.marks !== 'object' || Array.isArray(parsed.marks)) {
    throw invalid('Source marks file is malformed', 409);
  }
  return normalizeMarks(parsed.marks);
}

export async function readMarks(file = defaultMarksFile()) {
  try {
    return await readForUpdate(file);
  } catch {
    return {};
  }
}

export function setMark(identity, value, file = defaultMarksFile()) {
  if (!validIdentity(identity)) return Promise.reject(invalid('Invalid source mark identity'));
  if (value !== '' && !VALID_MARKS.has(value)) return Promise.reject(invalid('Invalid source mark'));
  if (typeof file !== 'string' || !file) return Promise.reject(invalid('Invalid source marks path'));
  const run = writeQueue.then(async () => {
    const directory = dirname(file);
    await mkdir(directory, { recursive: true });
    const directoryInfo = await lstat(directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) {
      throw invalid('Source marks directory is not safe to update', 409);
    }
    const marks = await readForUpdate(file);
    const next = { ...marks };
    if (value === '') delete next[identity];
    else next[identity] = value;
    if (Object.keys(next).length > MAX_MARK_ENTRIES) throw invalid('Too many source marks', 409);
    const payload = JSON.stringify({ version: 1, marks: next }, null, 2) + '\n';
    if (Buffer.byteLength(payload, 'utf8') > MAX_MARKS_BYTES) throw invalid('Source marks file is too large', 409);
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
    return next;
  });
  writeQueue = run.catch(() => {});
  return run;
}
