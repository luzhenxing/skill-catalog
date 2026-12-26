// Read-only update inspection for skills installed from GitHub.
// This module only talks to the public Git Trees API. It never downloads
// repository archives or writes to the installed skill or the CLI lock file.

export const GITHUB_API_BASE = 'https://api.github.com';
export const UPDATE_CHECK_TIMEOUT_MS = 10000;
export const UPDATE_CHECK_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const UPDATE_DIFF_LIMIT = 200;

const ownerPattern = /^[\w.-]+$/;
const directoryPattern = /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/;
const treeHashPattern = /^[a-f0-9]{40}$/i;

function unavailable(reason, extra = {}) {
  return { status: 'unavailable', reason, ...extra };
}

function safeName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 100 && ownerPattern.test(value) && value !== '.' && value !== '..';
}

function safeDirectory(value) {
  return value === '' || (typeof value === 'string' && value.length <= 1024 && directoryPattern.test(value) && !value.split('/').some(part => part === '.' || part === '..'));
}

function validTarget(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false;
  const { owner, repo, directory, lockHash, localHash } = target;
  if (!safeName(owner) || !safeName(repo)) return false;
  if (!safeDirectory(directory)) return false;
  if (typeof lockHash !== 'string' || !treeHashPattern.test(lockHash)) return false;
  if (localHash !== null && (typeof localHash !== 'string' || !treeHashPattern.test(localHash))) return false;
  return true;
}

function header(response, name) {
  try {
    if (typeof response?.headers?.get === 'function') return response.headers.get(name);
    if (response?.headers && typeof response.headers === 'object') {
      const key = Object.keys(response.headers).find(item => item.toLowerCase() === name.toLowerCase());
      if (key !== undefined) return response.headers[key];
    }
  } catch {}
  return null;
}

async function readResponseText(response, maxBytes) {
  const body = response?.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += chunk.byteLength;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch {}
          return { tooLarge: true };
        }
        chunks.push(chunk);
      }
    } catch {
      return { failed: true };
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { text: new TextDecoder().decode(merged) };
  }
  try {
    const text = await response.text();
    if (typeof text !== 'string') return { invalid: true };
    if (new TextEncoder().encode(text).byteLength > maxBytes) return { tooLarge: true };
    return { text };
  } catch {
    return { failed: true };
  }
}

function blobMap(entries, prefix) {
  const map = new Map();
  for (const entry of entries) {
    if (!entry || entry.type !== 'blob' || typeof entry.path !== 'string' || typeof entry.sha !== 'string') continue;
    if (prefix && !entry.path.startsWith(prefix)) continue;
    const path = prefix ? entry.path.slice(prefix.length) : entry.path;
    if (!path) continue;
    map.set(path, { sha: entry.sha.toLowerCase(), mode: typeof entry.mode === 'string' ? entry.mode : '' });
  }
  return map;
}

function diffBlobs(before, after) {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const files = [];
  let total = 0;
  for (const path of paths) {
    const oldFile = before.get(path);
    const newFile = after.get(path);
    if (oldFile && newFile && oldFile.sha === newFile.sha && oldFile.mode === newFile.mode) continue;
    total++;
    if (files.length < UPDATE_DIFF_LIMIT) files.push({ path, change: !oldFile ? 'added' : !newFile ? 'removed' : 'modified' });
  }
  return { files, total };
}

export async function checkGithubUpdate(target, {
  fetchImpl = globalThis.fetch,
  apiBase = GITHUB_API_BASE,
  timeoutMs = UPDATE_CHECK_TIMEOUT_MS,
  maxResponseBytes = UPDATE_CHECK_MAX_RESPONSE_BYTES,
  signal,
} = {}) {
  if (!validTarget(target)) return unavailable('invalid-target');
  if (target.localHash === null) return unavailable('local-unreadable');
  const owner = target.owner, repo = target.repo;
  const directory = target.directory || '';
  const lockHash = target.lockHash.toLowerCase();
  const localHash = target.localHash.toLowerCase();
  const localModified = localHash !== lockHash;
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof doFetch !== 'function') return unavailable('network');

  const base = String(apiBase).replace(/\/+$/, '');
  const byteLimit = Number(maxResponseBytes);
  const maxBytes = Number.isFinite(byteLimit) && byteLimit > 0 ? Math.floor(byteLimit) : UPDATE_CHECK_MAX_RESPONSE_BYTES;
  async function requestTree(ref) {
    const url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1, Number(timeoutMs) || UPDATE_CHECK_TIMEOUT_MS));
    timer.unref?.();
    const abortFromCaller = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener?.('abort', abortFromCaller, { once: true });
    try {
      let response;
      try {
        // Only the fixed GitHub API host, the verified owner/repo and a tree ref
        // are sent. No local path, file content, tag or session data leaves here.
        response = await doFetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'skill-catalog-update-check',
            'X-GitHub-Api-Version': '2022-11-28',
          },
          signal: controller.signal,
        });
      } catch {
        return { error: signal?.aborted ? 'aborted' : timedOut ? 'timeout' : 'network' };
      }
      if (signal?.aborted) return { error: 'aborted' };
      if (timedOut) return { error: 'timeout' };
      const status = Number(response?.status) || 0;
      if (!response?.ok) {
        const remaining = header(response, 'x-ratelimit-remaining');
        const rateLimited = status === 429 || (status === 403 && remaining === '0');
        return { error: rateLimited ? 'rate-limited' : 'http-error', ...(status ? { httpStatus: status } : {}) };
      }
      const declaredLength = Number(header(response, 'content-length'));
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) return { error: 'response-too-large' };
      const read = await readResponseText(response, maxBytes);
      if (read.tooLarge) return { error: 'response-too-large' };
      if (read.failed) return { error: signal?.aborted ? 'aborted' : timedOut ? 'timeout' : 'network' };
      if (read.invalid || typeof read.text !== 'string') return { error: 'invalid-response' };
      if (signal?.aborted) return { error: 'aborted' };
      if (timedOut) return { error: 'timeout' };
      const text = read.text;
      let data;
      try { data = JSON.parse(text); } catch { return { error: 'invalid-response' }; }
      if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.sha !== 'string' || !treeHashPattern.test(data.sha)) return { error: 'invalid-response' };
      if (data.truncated === true) return { error: 'tree-truncated' };
      if (!Array.isArray(data.tree)) return { error: 'invalid-response' };
      return { tree: { sha: data.sha.toLowerCase(), tree: data.tree } };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', abortFromCaller);
    }
  }

  const head = await requestTree('HEAD');
  if (head.error) return unavailable(head.error, head.httpStatus ? { httpStatus: head.httpStatus } : {});

  const entries = head.tree.tree;
  const currentHash = directory === ''
    ? head.tree.sha
    : (entries.find(entry => entry?.type === 'tree' && entry.path === directory && typeof entry.sha === 'string' && treeHashPattern.test(entry.sha))?.sha?.toLowerCase() ?? null);
  let moved = null;
  if (!currentHash && directory !== '') {
    const match = entries.find(entry => entry?.type === 'tree' && entry.path !== directory && typeof entry.path === 'string' && typeof entry.sha === 'string' && entry.sha.toLowerCase() === lockHash);
    if (match) moved = { from: directory, to: match.path, sameContent: true };
  }

  if (currentHash === lockHash) {
    return {
      status: localModified ? 'local-modified' : 'current',
      upstreamChanged: false,
      localModified,
      checkedAt: new Date().toISOString(),
    };
  }

  const upstreamChanged = true;
  const baseResult = { upstreamChanged, localModified };
  if (moved) {
    return {
      ...baseResult,
      status: localModified ? 'both-changed' : 'upstream-updated',
      moved,
      files: [],
      fileCount: 0,
      filesTruncated: false,
      checkedAt: new Date().toISOString(),
    };
  }
  if (!currentHash) {
    return {
      ...baseResult,
      status: localModified ? 'both-changed' : 'upstream-updated',
      locationMissing: true,
      files: null,
      checkedAt: new Date().toISOString(),
    };
  }

  const old = await requestTree(lockHash);
  let files = null;
  let fileCount;
  let filesTruncated = false;
  let diffError;
  if (old.tree) {
    const prefix = directory === '' ? '' : directory + '/';
    // Fetching by the locked tree SHA roots the response at the Skill folder;
    // verify that before comparing it with the directory's blobs.
    if (old.tree.sha !== lockHash) diffError = 'invalid-response';
    else {
      const diff = diffBlobs(blobMap(old.tree.tree, ''), blobMap(entries, prefix));
      files = diff.files;
      fileCount = diff.total;
      filesTruncated = diff.total > diff.files.length;
    }
  } else {
    diffError = old.error;
  }
  return {
    ...baseResult,
    status: localModified ? 'both-changed' : 'upstream-updated',
    files,
    ...(Number.isSafeInteger(fileCount) ? { fileCount, filesTruncated } : {}),
    ...(diffError ? { diffError } : {}),
    checkedAt: new Date().toISOString(),
  };
}
