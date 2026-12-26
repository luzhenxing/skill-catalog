import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalog, identityFor, describeSource, usageText, insertSkillToken, classifyProvenance } from '../catalog-core.js';

const skill = (overrides = {}) => ({ name: 'demo', description: 'Example skill', provider: 'filesystem', source: 'user-dsh', path: 'C:\\Users\\a\\.dsh\\skills\\demo\\SKILL.md', invocation: { userInvocable: true, modelInvocable: true }, ...overrides });

test('normalizes only winning catalog entries and preserves completeness', () => {
  const result = normalizeCatalog({ complete: false, skills: [skill(), skill({ name: 'system', source: 'bundled', invocation: { userInvocable: false, modelInvocable: true } })] });
  assert.equal(result.complete, false);
  assert.deepEqual(result.skills.map(x => [x.name, x.canUse]), [['demo', true], ['system', false]]);
});

test('identity includes provider, source, location and name', () => {
  assert.notEqual(identityFor(skill()), identityFor(skill({ source: 'project-dsh' })));
  assert.notEqual(identityFor(skill()), identityFor(skill({ path: 'D:\\other\\SKILL.md' })));
  assert.equal(identityFor(skill()), identityFor(skill()));
});

test('source never infers authorship from a user directory', () => {
  assert.equal(describeSource(skill()).kind, 'unconfirmed');
  assert.equal(describeSource(skill({ source: 'bundled' })).kind, 'bundled');
  assert.equal(describeSource(skill(), 'self').kind, 'self');
  assert.equal(describeSource(skill(), 'third-party').kind, 'third-party');
});

test('only a matching installed Skill at the canonical user-agents path is third-party', () => {
  const root = 'C:\\Users\\a\\.agents';
  const installed = { version: 3, skills: { demo: { source: 'vendor/repo', sourceType: 'github', sourceUrl: 'https://github.com/vendor/repo.git', skillPath: 'skills/demo/SKILL.md', skillFolderHash: 'a'.repeat(40) } } };
  const canonical = 'C:\\Users\\a\\.agents\\skills\\demo\\SKILL.md';
  const candidate = skill({ source: 'user-agents', path: canonical });
  assert.equal(classifyProvenance(candidate, installed, root, canonical, root).kind, 'unconfirmed');
  assert.deepEqual(classifyProvenance(candidate, installed, root, canonical, root, 'a'.repeat(40)), {
    kind: 'third-party',
    evidence: 'skills CLI 安装记录与目录哈希一致',
    modified: false,
    install: { sourceType: 'github', label: 'https://github.com/vendor/repo', url: 'https://github.com/vendor/repo' }
  });
  assert.equal(classifyProvenance(candidate, installed, root, 'C:\\outside\\demo\\SKILL.md', root).kind, 'unconfirmed');
  assert.equal(classifyProvenance(candidate, installed, root, canonical, 'C:\\outside').kind, 'unconfirmed');
  assert.equal(classifyProvenance(skill({ source: 'user-dsh', path: canonical }), installed, root, canonical, root).kind, 'unconfirmed');
});

test('lock claims alone cannot prove installed provenance', () => {
  const root = 'C:\\Users\\a\\.agents';
  const canonical = root + '\\skills\\demo\\SKILL.md';
  const candidate = skill({ source: 'user-agents', path: canonical });
  const entry = { sourceType: 'github', sourceUrl: 'https://github.com/vendor/repo.git', source: 'vendor/repo', skillPath: 'skills/demo/SKILL.md', skillFolderHash: 'a'.repeat(40) };
  const classify = record => classifyProvenance(candidate, { version: 3, skills: { demo: record } }, root, canonical, root, 'a'.repeat(40)).kind;
  assert.equal(classify({ ...entry, skillPath: '../demo/SKILL.md' }), 'unconfirmed');
  // A repository directory may differ from the installed alias (e.g. react-best-practices).
  assert.equal(classify({ ...entry, skillPath: 'skills/other/SKILL.md' }), 'third-party');
  assert.equal(classify({ ...entry, skillPath: 'SKILL.md' }), 'third-party'); // root-level repository skill (anysearch)
  assert.equal(classify({ ...entry, skillPath: 'skills//demo/SKILL.md' }), 'unconfirmed');
  assert.equal(classify({ ...entry, skillPath: 'skills/demo/other.md' }), 'unconfirmed');
  assert.equal(classify({ ...entry, sourceUrl: 'https://evil.example/repo' }), 'unconfirmed');
  assert.equal(classify({ ...entry, skillFolderHash: '' }), 'unconfirmed');
  assert.equal(classify({ ...entry, skillPath: 'C:/outside/SKILL.md' }), 'unconfirmed');
  assert.equal(classify({ ...entry, skillPath: 'skills\\demo\\SKILL.md' }), 'unconfirmed');
  assert.equal(classifyProvenance(candidate, { version: 2, skills: { demo: entry } }, root, canonical, root, 'a'.repeat(40)).kind, 'unconfirmed');
  assert.equal(classifyProvenance(candidate, { version: 3, skills: { other: entry } }, root, canonical, root, 'a'.repeat(40)).kind, 'unconfirmed');
  const changed = classifyProvenance(candidate, { version: 3, skills: { demo: entry } }, root, canonical, root, 'b'.repeat(40));
  assert.equal(changed.kind, 'third-party');
  assert.equal(changed.modified, true);
  assert.match(changed.evidence, /已修改/);
  const dated = classifyProvenance(candidate, { version: 3, skills: { demo: { ...entry, installedAt: '2026-12-10T01:35:15.166Z' } } }, root, canonical, root, 'a'.repeat(40));
  assert.equal(dated.install.installedAt, '2026-12-10T01:35:15.166Z');
  const undated = classifyProvenance(candidate, { version: 3, skills: { demo: { ...entry, installedAt: 'not-a-time' } } }, root, canonical, root, 'a'.repeat(40));
  assert.equal(undated.kind, 'third-party');
  assert.equal(undated.install.installedAt, undefined);
  assert.equal(classifyProvenance(skill({ source: 'bundled' }), null, root).kind, 'bundled');
});

test('well-known installs expose verified source, time and a modified flag from the skills lock', () => {
  const root = 'C:\\Users\\a\\.agents';
  const canonical = root + '\\skills\\demo\\SKILL.md';
  const candidate = skill({ source: 'user-agents', path: canonical });
  const digest = 'sha256:' + 'c'.repeat(64);
  const entry = {
    sourceType: 'well-known',
    source: 'open.feishu.cn',
    sourceBaseUrl: 'https://open.feishu.cn',
    sourceUrl: 'https://open.feishu.cn/.well-known/skills/demo/SKILL.md',
    skillFolderHash: '',
    wellKnownDigest: digest,
    installedAt: '2026-12-10T01:35:15.166Z'
  };
  const lock = record => ({ version: 3, skills: { demo: record } });
  const verified = classifyProvenance(candidate, lock(entry), root, canonical, root, digest);
  assert.deepEqual(verified, {
    kind: 'third-party',
    evidence: 'skills CLI 安装记录与目录哈希一致',
    modified: false,
    install: {
      sourceType: 'well-known',
      label: 'open.feishu.cn',
      url: 'https://open.feishu.cn',
      installedAt: '2026-12-10T01:35:15.166Z'
    }
  });
  const changed = classifyProvenance(candidate, lock(entry), root, canonical, root, 'sha256:' + 'd'.repeat(64));
  assert.equal(changed.kind, 'third-party');
  assert.equal(changed.modified, true);
  assert.equal(changed.install.sourceType, 'well-known');
  // Current CLI also writes .well-known/agent-skills URLs.
  assert.equal(classifyProvenance(candidate, lock({ ...entry, sourceUrl: 'https://open.feishu.cn/.well-known/agent-skills/demo/SKILL.md' }), root, canonical, root, digest).kind, 'third-party');
  for (const invalid of [
    { ...entry, sourceBaseUrl: 'http://open.feishu.cn' },
    { ...entry, sourceBaseUrl: 'https://evil.example' },
    { ...entry, sourceUrl: 'https://open.feishu.cn/.well-known/skills/other/SKILL.md' },
    { ...entry, sourceUrl: 'https://open.feishu.cn.evil.example/.well-known/skills/demo/SKILL.md' },
    { ...entry, source: 'evil.example' },
    { ...entry, wellKnownDigest: '' },
    { ...entry, wellKnownDigest: 'sha256:abc' },
    { ...entry, skillFolderHash: 'a'.repeat(40) }
  ]) {
    assert.equal(classifyProvenance(candidate, lock(invalid), root, canonical, root, digest).kind, 'unconfirmed', JSON.stringify(invalid));
  }
  assert.equal(classifyProvenance(candidate, lock(entry), root, canonical, root).kind, 'unconfirmed');
});

test('usage text reflects a user-invocable skill', () => {
  assert.match(usageText(skill()), /\/demo/);
  assert.equal(usageText(skill({ invocation: { userInvocable: false, modelInvocable: true } })).includes('/demo'), false);
});

test('insert token at start only and preserve draft content', () => {
  assert.equal(insertSkillToken('demo', 'What next?'), '/demo What next?');
  assert.equal(insertSkillToken('demo', ''), '/demo ');
  assert.equal(insertSkillToken('demo', '/other Work'), '/demo /other Work');
});
