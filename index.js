import { lstat, open, opendir, readFile, realpath } from 'node:fs/promises';
import { join, dirname, resolve, posix } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { classifyProvenance, identityFor, installedRecordFor, normalizeCatalog } from './catalog-core.js';
import { displaySummary } from './bilingual.js';
import { addTag, defaultLegacyMarksFile, defaultTagsFile, deleteTag, readTags, setSkillTags, updateTag } from './tag-store.js';
import { completeSummaryBatch, summaryProgress } from './summary-completion.js';
import { checkGithubUpdate } from './update-check.js';

const MAX_SKILL_DEPTH = 8;
const MAX_SKILL_ENTRIES = 512;
const MAX_SKILL_FILE_BYTES = 1024 * 1024;
const MAX_SKILL_TOTAL_BYTES = 4 * 1024 * 1024;

function gitObjectHash(kind, data) {
  return createHash('sha1').update(`${kind} ${data.length}\0`).update(data).digest();
}

// The skills CLI stores GitHub folder hashes with text line endings normalized
// to LF. Normalizing CRLF here prevents Windows checkouts from looking edited.
// NUL bytes mark binary content, which must keep its exact bytes.
function normalizedGitBlob(content) {
  if (content.includes(0)) return content;
  let index = content.indexOf('\r\n');
  if (index === -1) return content;
  const parts = [];
  let start = 0;
  while (index !== -1) {
    parts.push(content.subarray(start, index));
    start = index + 1;
    index = content.indexOf('\r\n', start);
  }
  parts.push(content.subarray(start));
  return Buffer.concat(parts);
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

// Fail closed: no links, non-regular files, unexpectedly large trees or changing entries.
// One read produces both hashes used by the skills CLI: the GitHub folder hash
// (git tree/object SHA-1) and the well-known digest (sha256 over sorted files).
async function hashSkillTree(directory) {
  let entries = 0;
  let bytes = 0;
  async function hashTree(current, depth, relative = '') {
    if (depth > MAX_SKILL_DEPTH) throw new Error('Skill tree too deep');
    if (!samePath(await realpath(current), resolve(current))) throw new Error('Skill directory resolved outside its path');
    const listing = await opendir(current);
    const members = [];
    const files = [];
    try {
      for await (const { name } of listing) {
        if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) throw new Error('Invalid skill entry');
        if (++entries > MAX_SKILL_ENTRIES) throw new Error('Skill tree too large');
        const path = join(current, name);
        const info = await lstat(path);
        if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error('Unsupported skill entry');
        let mode, hash;
        if (info.isDirectory()) {
          mode = '40000';
          const child = await hashTree(path, depth + 1, relative ? `${relative}/${name}` : name);
          hash = child.hash;
          files.push(...child.files);
        } else {
          if (info.size > MAX_SKILL_FILE_BYTES || bytes + info.size > MAX_SKILL_TOTAL_BYTES) throw new Error('Skill file too large');
          if (!samePath(await realpath(path), resolve(path))) throw new Error('Skill file resolved outside its directory');
          const handle = await open(path, 'r');
          let content;
          try {
            const opened = await handle.stat();
            if (!opened.isFile() || opened.size !== info.size || (opened.ino && info.ino && opened.ino !== info.ino)) throw new Error('Skill file changed');
            content = Buffer.allocUnsafe(info.size);
            let offset = 0;
            while (offset < content.length) {
              const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
              if (!bytesRead) throw new Error('Skill file shortened');
              offset += bytesRead;
            }
          } finally { await handle.close(); }
          const after = await lstat(path);
          if (!after.isFile() || (after.ino && info.ino && after.ino !== info.ino) || after.size !== content.length || !samePath(await realpath(path), resolve(path))) throw new Error('Skill file changed');
          bytes += content.length;
          if (bytes > MAX_SKILL_TOTAL_BYTES) throw new Error('Skill tree too large');
          mode = '100644';
          hash = gitObjectHash('blob', normalizedGitBlob(content));
          files.push({ path: relative ? `${relative}/${name}` : name, content });
        }
        members.push({ name, mode, hash });
      }
    } finally { await listing.close().catch(() => {}); }
    members.sort((a, b) => Buffer.compare(Buffer.from(a.name + (a.mode === '40000' ? '/' : '')), Buffer.from(b.name + (b.mode === '40000' ? '/' : ''))));
    if (!samePath(await realpath(current), resolve(current))) throw new Error('Skill directory changed');
    const body = Buffer.concat(members.flatMap(({ name, mode, hash }) => [Buffer.from(`${mode} ${name}\0`), hash]));
    return { hash: gitObjectHash('tree', body), files };
  }
  try {
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink()) return null;
    const tree = await hashTree(directory, 0);
    const wellKnown = createHash('sha256');
    for (const file of tree.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
      wellKnown.update(file.path, 'utf8');
      wellKnown.update('\0');
      wellKnown.update(file.content);
      wellKnown.update('\0');
    }
    return { git: tree.hash.toString('hex'), wellKnown: `sha256:${wellKnown.digest('hex')}` };
  } catch { return null; }
}

export async function hashSkillDirectory(directory) {
  return (await hashSkillTree(directory))?.git ?? null;
}

export async function hashSkillWellKnown(directory) {
  return (await hashSkillTree(directory))?.wellKnown ?? null;
}

function agentsHome() {
  const configured = process.env.DSH_AGENTS_HOME;
  return configured?.trim() ? configured : join(homedir(), '.agents');
}

async function readInstallLock(home) {
  // The skills CLI owns this one file; never follow a link to arbitrary contents.
  const path = join(home, '.skill-lock.json');
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 1024 * 1024) return null;
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

async function provenanceFor(skill, lock, home, canonicalHome) {
  if (skill.source === 'bundled') return classifyProvenance(skill);
  if (skill.source !== 'user-agents' || typeof skill.path !== 'string') return classifyProvenance(skill);
  const record = installedRecordFor(skill, lock, home, skill.path, home);
  // Reject unrelated provider paths before touching their filesystem entries.
  if (!record) return classifyProvenance(skill);
  try {
    const canonical = await realpath(skill.path);
    if (!installedRecordFor(skill, lock, home, canonical, canonicalHome)) return classifyProvenance(skill);
    const hashes = await hashSkillTree(dirname(skill.path));
    if (!hashes) return classifyProvenance(skill);
    const hash = record.sourceType === 'github' ? hashes.git : hashes.wellKnown;
    return classifyProvenance(skill, lock, home, canonical, canonicalHome, hash);
  } catch {
    return classifyProvenance(skill);
  }
}

// Resolve the exact upstream target from the validated CLI lock record. The
// public provenance only carries display fields; the owner/repo, Skill path
// and locked tree hash stay server-side and are re-verified for every check.
async function githubUpdateTargetFor(skill, lock, home, canonicalHome) {
  if (skill.source !== 'user-agents' || typeof skill.path !== 'string') return null;
  if (!installedRecordFor(skill, lock, home, skill.path, home)) return null;
  try {
    const canonical = await realpath(skill.path);
    if (!installedRecordFor(skill, lock, home, canonical, canonicalHome)) return null;
    const record = lock.skills[skill.name];
    if (!record || record.sourceType !== 'github') return null;
    const [owner, repo] = record.source.split('/');
    const folder = posix.dirname(record.skillPath);
    const hashes = await hashSkillTree(dirname(skill.path));
    return {
      owner,
      repo,
      directory: folder === '.' ? '' : folder,
      lockHash: record.skillFolderHash,
      localHash: hashes?.git ?? null,
    };
  } catch {
    return null;
  }
}

async function resolveView(ctx, sessionId) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200) throw httpError(400, 'Invalid session id');
  const resolved = await ctx.sessionController.resolveAgent(sessionId);
  if (!resolved.agent) throw httpError(404, 'Session not available');
  const agent = resolved.agent;
  // dsh-agent-loop mints createScope(loopCtx, agent), so the Agent itself is
  // the registry's opaque scope key (not agent.scope, the scope holder).
  return { cwd: ctx.workingDirectory.get(agent.session), scope: agent };
}

export async function readCatalog(ctx, sessionId, { tagsFile = defaultTagsFile(), marksFile = defaultLegacyMarksFile() } = {}) {
  const snapshot = await ctx.skills.snapshot(await resolveView(ctx, sessionId));
  const home = agentsHome();
  const [lock, canonicalHome, tagState] = await Promise.all([
    readInstallLock(home),
    realpath(home).catch(() => null),
    readTags(tagsFile, marksFile),
  ]);
  const activeTagIds = new Set(tagState.tags.map(tag => tag.id));
  const tagIdsFor = skill => {
    const ids = [];
    for (const id of tagState.assignments[identityFor(skill)] || []) {
      if (id !== 'builtin' && activeTagIds.has(id) && !ids.includes(id)) ids.push(id);
    }
    if (skill.source === 'bundled' && activeTagIds.has('builtin')) ids.push('builtin');
    return ids;
  };
  const catalog = normalizeCatalog({ ...snapshot, skills: await Promise.all(snapshot.skills.map(async skill => {
    return {
    ...skill,
    provenance: await provenanceFor(skill, lock, home, canonicalHome),
    tagIds: tagIdsFor(skill),
    ...(() => {
      const zh = displaySummary(skill, 'zh');
      return zh.translated ? { translations: { zh: {
        ...(zh.brief !== skill.description ? { brief: zh.brief } : {}),
        ...(zh.description !== skill.description ? { description: zh.description } : {}),
        ...(zh.whenToUse !== skill.whenToUse ? { whenToUse: zh.whenToUse } : {})
      } } } : {};
    })()
  }; })) });
  const usage = Object.fromEntries(tagState.tags.map(tag => [tag.id, 0]));
  for (const ids of Object.values(tagState.assignments)) {
    for (const id of ids) if (id !== 'builtin' && Object.hasOwn(usage, id)) usage[id]++;
  }
  usage.builtin = catalog.skills.filter(item => item.source === 'bundled').length;
  const tags = tagState.tags.map(tag => ({ ...tag, usageCount: usage[tag.id] ?? 0 }));
  return { ...catalog, tags, summary: summaryProgress(catalog) };
}

export async function readDetail(ctx, sessionId, name) {
  if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw httpError(400, 'Invalid skill name');
  const options = await resolveView(ctx, sessionId);
  const definition = await ctx.skills.get(name, options);
  if (!definition) throw httpError(404, 'Skill not found');
  return { name: definition.name, description: definition.description, whenToUse: definition.whenToUse || '', body: definition.content || '' };
}

export function completeSummaries(ctx, sessionId, options = {}) {
  return completeSummaryBatch(ctx, sessionId, { ...options, readCatalog, resolveView });
}

export const inject = ['webServer', 'connection', 'sessionController', 'workingDirectory', 'skills'];

// Current WebServer authenticates the route before calling the handler and passes
// the admitted peer as the third argument. Older DSH releases passed only (req, res);
// keep that path for older hosts, without re-admitting requests on current hosts.
function admitRequest(ctx, req, peer) {
  if (peer !== undefined) return peer?.principal ? { peer } : { rejection: 403 };
  if (typeof ctx.connection?.admit !== 'function') return { rejection: 401 };
  try {
    return ctx.connection.admit(req) ?? { rejection: 401 };
  } catch {
    return { rejection: 401 };
  }
}

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function sendError(res, error) {
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  sendJson(res, status, {
    error: status === 500 ? 'Internal server error' : error.message,
    ...(status !== 500 && typeof error?.code === 'string' ? { code: error.code } : {}),
  });
}

export function apply(ctx, { summaryFile, tagsFile = defaultTagsFile(), marksFile = defaultLegacyMarksFile(), updateFetch, updateTimeoutMs } = {}) {
  const dispose = ctx.webServer.register({
    kind: 'exact', path: '/skill-catalog/api',
    async handler(req, res, peer) {
      const admission = admitRequest(ctx, req, peer);
      if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
      if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
      try {
        if (req.method !== 'GET') { res.writeHead(405, { Allow: 'GET' }); res.end(); return; }
        const url = new URL(req.url, 'http://localhost');
        const sessionId = url.searchParams.get('sessionId');
        const detail = url.searchParams.get('detail');
        const data = detail === null ? await readCatalog(ctx, sessionId, { tagsFile, marksFile }) : await readDetail(ctx, sessionId, detail);
        sendJson(res, 200, data);
      } catch (error) {
        sendError(res, error);
      }
    }
  });
  const disposeTags = ctx.webServer.register({
    kind: 'exact', path: '/skill-catalog/api/tags',
    async handler(req, res, peer) {
      const admission = admitRequest(ctx, req, peer);
      if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
      if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      // A form POST from another site cannot set a custom header. The connection
      // admission additionally checks browser credentials and Origin/Host fences.
      if (req.headers['x-skill-catalog-request'] !== 'tag') { res.writeHead(403); res.end(); return; }
      try {
        const url = new URL(req.url, 'http://localhost');
        const sessionId = url.searchParams.get('sessionId');
        const action = url.searchParams.get('action');
        const options = await resolveView(ctx, sessionId);
        if (action === 'assign') {
          const identity = url.searchParams.get('identity');
          const snapshot = await ctx.skills.snapshot(options);
          if (!snapshot.skills.some(item => identityFor(item) === identity)) throw httpError(404, 'Skill not found');
          const raw = url.searchParams.get('tags') ?? '';
          await setSkillTags(identity, raw ? raw.split(',') : [], tagsFile, marksFile);
        } else if (action === 'create') {
          // Creating from tag management is library-only; the skill panel also
          // passes an identity to apply the new tag to that skill right away.
          const identity = url.searchParams.get('identity');
          if (identity !== null) {
            const snapshot = await ctx.skills.snapshot(options);
            if (!snapshot.skills.some(item => identityFor(item) === identity)) throw httpError(404, 'Skill not found');
          }
          await addTag({ name: url.searchParams.get('name'), color: url.searchParams.get('color'), identity }, tagsFile, marksFile);
        } else if (action === 'update') {
          const name = url.searchParams.get('name');
          await updateTag(url.searchParams.get('tagId'), {
            ...(name !== null ? { name } : {}),
            color: url.searchParams.get('color'),
          }, tagsFile, marksFile);
        } else if (action === 'delete') {
          await deleteTag(url.searchParams.get('tagId'), tagsFile, marksFile);
        } else {
          throw httpError(400, 'Invalid tag action');
        }
        const catalog = await readCatalog(ctx, sessionId, { tagsFile, marksFile });
        sendJson(res, 200, catalog);
      } catch (error) {
        sendError(res, error);
      }
    }
  });
  const disposeSummaries = ctx.webServer.register({
    kind: 'exact', path: '/skill-catalog/api/summaries',
    async handler(req, res, peer) {
      const admission = admitRequest(ctx, req, peer);
      if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
      if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      if (req.headers['x-skill-catalog-request'] !== 'summarize') { res.writeHead(403); res.end(); return; }
      const controller = new AbortController();
      const abortOnClose = () => { if (!res.writableEnded) controller.abort(); };
      res.on?.('close', abortOnClose);
      try {
        const url = new URL(req.url, 'http://localhost');
        const data = await completeSummaries(ctx, url.searchParams.get('sessionId'), {
          ...(summaryFile ? { file: summaryFile } : {}),
          readCatalog: (readCtx, sessionId) => readCatalog(readCtx, sessionId, { tagsFile, marksFile }),
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.writableEnded) return;
        sendJson(res, 200, data);
      } catch (error) {
        if (!controller.signal.aborted && !res.writableEnded) sendError(res, error);
      } finally {
        res.off?.('close', abortOnClose);
      }
    }
  });
  const disposeUpdateCheck = ctx.webServer.register({
    kind: 'exact', path: '/skill-catalog/api/update-check',
    async handler(req, res, peer) {
      const admission = admitRequest(ctx, req, peer);
      if ('rejection' in admission) { res.writeHead(admission.rejection); res.end(); return; }
      if (admission.peer.principal.kind !== 'owner') { res.writeHead(403); res.end(); return; }
      if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }); res.end(); return; }
      if (req.headers['x-skill-catalog-request'] !== 'update-check') { res.writeHead(403); res.end(); return; }
      const controller = new AbortController();
      const abortOnClose = () => { if (!res.writableEnded) controller.abort(); };
      res.on?.('close', abortOnClose);
      try {
        const url = new URL(req.url, 'http://localhost');
        const sessionId = url.searchParams.get('sessionId');
        const identity = url.searchParams.get('identity');
        if (typeof identity !== 'string' || !identity || identity.length > 2048) throw httpError(400, 'Invalid skill identity', 'update-invalid');
        const options = await resolveView(ctx, sessionId);
        const snapshot = await ctx.skills.snapshot(options);
        const skill = snapshot.skills.find(item => identityFor(item) === identity);
        if (!skill) throw httpError(404, 'Skill not found', 'update-not-found');
        const home = agentsHome();
        const [lock, canonicalHome] = await Promise.all([
          readInstallLock(home),
          realpath(home).catch(() => null),
        ]);
        const target = await githubUpdateTargetFor(skill, lock, home, canonicalHome);
        if (!target) throw httpError(400, 'Skill is not a verified GitHub installation', 'update-unsupported');
        const data = await checkGithubUpdate(target, {
          ...(updateFetch ? { fetchImpl: updateFetch } : {}),
          ...(Number.isFinite(updateTimeoutMs) && updateTimeoutMs > 0 ? { timeoutMs: updateTimeoutMs } : {}),
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.writableEnded) return;
        sendJson(res, 200, data);
      } catch (error) {
        if (!controller.signal.aborted && !res.writableEnded) sendError(res, error);
      } finally {
        res.off?.('close', abortOnClose);
      }
    }
  });
  ctx.effect(() => () => { disposeUpdateCheck(); disposeSummaries(); disposeTags(); dispose(); }, 'skill-catalog routes');
}
