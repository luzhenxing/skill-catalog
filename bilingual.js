// Presentation-only: never mutate a Skill summary or its SKILL.md source.
// curated-summaries.json pairs each short Chinese brief with its fuller description.
// Both name and original text must match: a later install with the same name
// but different meaning must not inherit this translation.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const CURATED_SUMMARIES_PATH = fileURLToPath(new URL('./curated-summaries.json', import.meta.url));
let curatedZh = new Map();
let activePath = CURATED_SUMMARIES_PATH;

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

export function validateCuratedEntries(value) {
  if (!Array.isArray(value)) throw new TypeError('Curated summaries must be an array');
  const entries = new Map();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.name !== 'string' || !entry.name || entries.has(entry.name)
      || typeof entry.source !== 'string'
      || typeof entry.brief !== 'string' || !entry.brief.trim()
      || typeof entry.zh !== 'string' || !entry.zh.trim()
      || !isChineseSummary(entry.brief) || !isChineseSummary(entry.zh)) {
      throw new TypeError('Invalid curated summary entry');
    }
    entries.set(entry.name, entry);
  }
  return entries;
}

// Reloading is synchronous and atomic at the map level: a complete JSON read
// replaces the previous lookup only after validation succeeds.
export function refreshCuratedSummaries(path = activePath) {
  const entries = JSON.parse(readFileSync(path, 'utf8'));
  curatedZh = validateCuratedEntries(entries);
  activePath = path;
  return [...curatedZh.values()];
}

export function curatedEntryFor(skill) {
  const candidate = curatedZh.get(skill.name);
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
  const curated = curatedEntryFor(skill);
  const hasDescription = nonEmpty(zh?.description);
  const hasWhenToUse = nonEmpty(zh?.whenToUse);
  const hasBrief = nonEmpty(zh?.brief);
  const description = hasDescription ? zh.description : curated?.zh ?? original.description;
  const brief = hasBrief ? zh.brief : curated?.brief ?? description;
  const whenToUse = hasWhenToUse ? zh.whenToUse : original.whenToUse;
  const translated = description !== original.description || whenToUse !== original.whenToUse || brief !== original.description;
  const fields = [
    [description, hasDescription || !!curated],
    [whenToUse, hasWhenToUse]
  ].filter(([value]) => !!value);
  if (brief !== description) fields.push([brief, hasBrief || !!curated?.brief]);
  const localized = fields.filter(([value, explicit]) => explicit || isChineseSummary(value)).length;
  const missing = fields.length - localized;
  return {
    brief, description, whenToUse, translated,
    note: missing ? (localized ? '部分内容暂无中文翻译' : '暂无中文翻译') : ''
  };
}

refreshCuratedSummaries(CURATED_SUMMARIES_PATH);
