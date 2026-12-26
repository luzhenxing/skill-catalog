// Presentation-only: never mutate a Skill summary or its SKILL.md source.
// Local summaries live in the machine's DSH data directory (never in this repo).
// Each entry pairs a short Chinese brief with its fuller description, and both
// name and original text must match: a later install with the same name but
// different meaning must not inherit this description.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function defaultSummariesFile(env = process.env) {
  const configured = env.DSH_HOME?.trim();
  return join(configured || join(homedir(), '.dsh'), 'storages', 'skill-catalog', 'summaries.json');
}

export const SUMMARIES_PATH = defaultSummariesFile();
let localSummaries = new Map();
let activePath = SUMMARIES_PATH;

function nonEmpty(value) {
  return typeof value === 'string' && !!value.trim();
}

export function comparableSource(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

export function isChineseSummary(value) {
  if (typeof value !== 'string') return false;
  const chinese = (value.match(/[\p{Script=Han}]/gu) || []).length;
  const latin = (value.match(/[a-z]/gi) || []).length;
  // A short Chinese keyword in English is not localization. Chinese technical
  // summaries can still contain many Latin product names (Node.js, React…).
  return chinese >= 5 || (chinese >= 2 && chinese >= latin);
}

export function validateSummaryEntries(value) {
  if (!Array.isArray(value)) throw new TypeError('Local summaries must be an array');
  const entries = new Map();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.name !== 'string' || !entry.name || entries.has(entry.name)
      || typeof entry.source !== 'string'
      || typeof entry.brief !== 'string' || !entry.brief.trim()
      || typeof entry.zh !== 'string' || !entry.zh.trim()
      || !isChineseSummary(entry.brief) || !isChineseSummary(entry.zh)) {
      throw new TypeError('Invalid local summary entry');
    }
    entries.set(entry.name, entry);
  }
  return entries;
}

// Reloading is synchronous and atomic at the map level: a complete JSON read
// replaces the previous lookup only after validation succeeds. A missing file
// (fresh clone or first run) is an empty set of local summaries.
export function refreshSummaries(path = activePath) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    localSummaries = new Map();
    activePath = path;
    return [];
  }
  const entries = JSON.parse(text);
  localSummaries = validateSummaryEntries(entries);
  activePath = path;
  return [...localSummaries.values()];
}

export function localSummaryFor(skill) {
  const candidate = localSummaries.get(skill.name);
  return candidate && comparableSource(candidate.source) === comparableSource(skill.description)
    ? candidate
    : undefined;
}

export function displaySummary(skill, language = 'zh') {
  const original = { description: skill.description, whenToUse: skill.whenToUse };
  const sourceFields = [original.description, original.whenToUse].filter(Boolean);
  if (!language.toLowerCase().startsWith('zh')) {
    const chinese = sourceFields.filter(isChineseSummary).length;
    return { ...original, brief: original.description, translated: false, note: chinese ? '暂无英文摘要' : '' };
  }

  const zh = skill.translations?.zh;
  const local = localSummaryFor(skill);
  const hasDescription = nonEmpty(zh?.description);
  const hasWhenToUse = nonEmpty(zh?.whenToUse);
  const hasBrief = nonEmpty(zh?.brief);
  const description = hasDescription ? zh.description : local?.zh ?? original.description;
  const brief = hasBrief ? zh.brief : local?.brief ?? description;
  const whenToUse = hasWhenToUse ? zh.whenToUse : original.whenToUse;
  const translated = description !== original.description || whenToUse !== original.whenToUse || brief !== original.description;
  const fields = [
    [description, hasDescription || !!local],
    [whenToUse, hasWhenToUse]
  ].filter(([value]) => !!value);
  if (brief !== description) fields.push([brief, hasBrief || !!local?.brief]);
  const localized = fields.filter(([value, explicit]) => explicit || isChineseSummary(value)).length;
  const missing = fields.length - localized;
  return {
    brief, description, whenToUse, translated,
    note: missing ? (localized ? '部分内容暂无中文翻译' : '暂无中文翻译') : ''
  };
}

refreshSummaries(SUMMARIES_PATH);
