import { win32 } from 'node:path';

export function normalizeCatalog(snapshot) {
  return {
    complete: snapshot.complete === true,
    skills: (snapshot.skills || []).map(skill => ({ ...skill, canUse: skill.invocation?.userInvocable === true }))
  };
}

export function identityFor(skill) {
  return JSON.stringify([skill.provider, skill.source, skill.path ?? skill.resourceBase ?? null, skill.name]);
}

export function describeSource(skill, override) {
  if (skill.source === 'bundled') return { kind: 'bundled', location: 'DSH 内置' };
  const location = {
    'project-dsh': '项目 .dsh', 'project-agents': '项目 .agents',
    'user-dsh': '用户 .dsh', 'user-agents': '用户 .agents',
    runtime: '运行时', custom: '自定义目录'
  }[skill.source] || skill.source || '未知位置';
  return { kind: override === 'self' || override === 'third-party' ? override : 'unconfirmed', location };
}

const unknownProvenance = { kind: 'unconfirmed', evidence: '' };
const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const folderHashPattern = /^[a-f0-9]{40}$/i;
const wellKnownDigestPattern = /^sha256:[a-f0-9]{64}$/i;
const safeHostnamePattern = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;

function safeHttpsUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

function installedTimestamp(value) {
  if (typeof value !== 'string' || value.length > 100) return '';
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

function installedRecord(record, name) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (record.sourceType === 'github') {
    if (typeof record.source !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(record.source)) return false;
    if (record.sourceUrl !== `https://github.com/${record.source}.git` || !folderHashPattern.test(record.skillFolderHash)) return false;
    if (typeof record.skillPath !== 'string') return false;
    const segments = record.skillPath.split('/');
    return segments.length >= 1 && segments.at(-1) === 'SKILL.md'
      && segments.every(segment => segment !== '.' && segment !== '..' && /^[a-zA-Z0-9_.-]+$/.test(segment));
  }
  if (record.sourceType === 'well-known') {
    if (typeof record.source !== 'string' || !safeHostnamePattern.test(record.source)) return false;
    if (record.skillFolderHash !== '' || !wellKnownDigestPattern.test(record.wellKnownDigest)) return false;
    const base = safeHttpsUrl(record.sourceBaseUrl);
    const sourceUrl = safeHttpsUrl(record.sourceUrl);
    if (!base || !sourceUrl || sourceUrl.origin !== base.origin) return false;
    const host = base.hostname.toLowerCase();
    if (record.source.toLowerCase() !== host && record.source.toLowerCase() !== host.replace(/^www\./, '')) return false;
    const basePath = base.pathname === '/' ? '' : base.pathname.replace(/\/+$/, '');
    const expectedPaths = ['skills', 'agent-skills'].map(kind => `${basePath}/.well-known/${kind}/${name}/SKILL.md`);
    return expectedPaths.includes(sourceUrl.pathname);
  }
  return false;
}

export function installedRecordFor(skill, lock, agentsHome, actualPath, actualHome) {
  if (skill.source !== 'user-agents' || !skillNamePattern.test(skill.name) || !agentsHome || !actualPath || !actualHome) return null;
  const home = win32.resolve(agentsHome).toLowerCase();
  if (win32.resolve(actualHome).toLowerCase() !== home) return null;
  const expected = win32.join(home, 'skills', skill.name, 'SKILL.md').toLowerCase();
  if (win32.resolve(actualPath).toLowerCase() !== expected || win32.resolve(skill.path || '').toLowerCase() !== expected) return null;
  if (lock?.version !== 3 || !lock.skills || typeof lock.skills !== 'object' || Array.isArray(lock.skills)) return null;
  if (!Object.hasOwn(lock.skills, skill.name) || !installedRecord(lock.skills[skill.name], skill.name)) return null;
  const record = lock.skills[skill.name];
  if (record.sourceType === 'github') {
    return {
      sourceType: 'github',
      label: `https://github.com/${record.source}`,
      url: `https://github.com/${record.source}`,
      installedAt: installedTimestamp(record.installedAt),
      expectedHash: record.skillFolderHash.toLowerCase(),
    };
  }
  const base = safeHttpsUrl(record.sourceBaseUrl);
  const basePath = base.pathname === '/' ? '' : base.pathname.replace(/\/+$/, '');
  return {
    sourceType: 'well-known',
    label: base.hostname,
    url: `${base.origin}${basePath}`,
    installedAt: installedTimestamp(record.installedAt),
    expectedHash: record.wellKnownDigest.toLowerCase(),
  };
}

export function classifyProvenance(skill, lock, agentsHome, actualPath, actualHome, actualHash) {
  if (skill.source === 'bundled') return { kind: 'bundled', evidence: 'DSH 内置' };
  const record = installedRecordFor(skill, lock, agentsHome, actualPath, actualHome);
  if (!record || typeof actualHash !== 'string' || !actualHash) return { ...unknownProvenance };
  const modified = record.expectedHash !== actualHash.toLowerCase();
  return {
    kind: 'third-party',
    evidence: modified ? 'skills CLI 安装记录；目录与安装时不一致（已修改）' : 'skills CLI 安装记录与目录哈希一致',
    modified,
    install: {
      sourceType: record.sourceType,
      label: record.label,
      url: record.url,
      ...(record.installedAt ? { installedAt: record.installedAt } : {}),
    },
  };
}

export function usageText(skill) {
  if (skill.invocation?.userInvocable) return `在对话中输入 /${skill.name}，或点击“使用”将它加入下一条消息。`;
  if (skill.invocation?.modelInvocable) return '该 Skill 可由模型在适合的任务中调用，不支持用户手动触发。';
  return '该 Skill 当前不支持直接调用。';
}

export function insertSkillToken(name, draft) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) throw new Error('Invalid skill name');
  return `/${name} ${draft}`;
}
