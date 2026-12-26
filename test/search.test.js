import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Load the browser client without mounting UI: the test hook exports the same
// pure search helpers that render the Drawer.
let factory;
const code = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');
vm.runInNewContext(code, {
  URL,
  URLSearchParams,
  window: { __ModuleLoader__: { load(module) { factory = module.factory; } } },
});
let api;
const requireForTest = () => ({ createElement() {} });
requireForTest.__skillCatalogTest = (_draft, clientApi) => { api = clientApi; };
factory(requireForTest);

const tags = [
  { id: 'tag-self', name: '自建', builtin: false },
  { id: 'tag-third', name: '第三方', builtin: false },
  { id: 'tag-feishu', name: '飞书', builtin: false },
  { id: 'tag-review', name: '审查', builtin: false },
  { id: 'tag-design', name: '设计', builtin: false },
  { id: 'tag-search', name: '搜索', builtin: false },
];
const tagIds = names => names.map(name => tags.find(tag => tag.name === name).id);
const skill = (name, description, brief, zh, tagNames = [], extra = {}) => ({
  name,
  description,
  whenToUse: '',
  source: 'user-agents',
  translations: { zh: { brief, description: zh } },
  tagIds: tagIds(tagNames),
  ...extra,
});

// A compact, independent corpus for the production ranking contract. It is not
// the user's real catalog; descriptions are shortened but keep the terms that
// decide each representative query.
const catalog = [
  skill('lark-sheets',
    '飞书电子表格：创建和操作电子表格，读写单元格、公式、图表，支持导入导出。',
    '创建和编辑飞书电子表格，读写单元格与公式，也能处理图表和导入导出。',
    '飞书电子表格：创建和操作电子表格，支持导入导出、公式计算与统计可视化。', ['飞书']),
  skill('lark-base',
    '飞书多维表格（Base）操作：建表、字段、记录、视图、统计、公式。',
    '读写飞书多维表格（Base），管理数据表、字段、记录和视图。',
    '飞书多维表格（Base）操作：建表、字段、记录、视图、统计、公式。', ['飞书']),
  skill('lark-doc',
    '飞书云文档内容操作：读取、创建、编辑文档，插入或下载图片附件。表格或 Base 内部数据操作不在本 skill。',
    '读取、创建和编辑飞书云文档与 Wiki 页面。',
    '飞书云文档内容操作：读写、创建和编辑飞书云文档，支持图片附件；表格或 Base 内部数据操作不在本 skill。', ['飞书']),
  skill('lark-mail',
    '飞书邮箱：写邮件、收信、邮件规则。',
    '管理飞书邮箱和邮件。',
    '飞书邮箱：写邮件、收信、邮件规则。', ['飞书']),
  skill('archify',
    'Create validated architecture, workflow, sequence, data-flow, lifecycle and waterfall diagrams as explorable standalone HTML.',
    '把架构、流程、时序或数据关系画成可交互的 HTML 图表，并支持导出。',
    '根据需求或 Mermaid 生成架构、流程、时序、数据流、ERD、类图、树、时间线等可交互 HTML 图表，支持深浅主题、动画和导出；不适用于仪表盘。', ['第三方']),
  skill('design-system',
    'Design tokens and component specifications for slide generation.',
    '用令牌、组件规范和样式创建统一的设计系统与演示文稿。',
    '用于设计令牌、组件规范和可复用的样式系统。', ['第三方']),
  skill('web-design-guidelines',
    'Review UI code for Web Interface Guidelines compliance. Use when asked to review my UI, check accessibility, audit design, review UX.',
    '按 Web 界面规范检查前端代码，找出可访问性、交互和体验问题。',
    '审查界面代码是否符合 Web Interface Guidelines，可用于 UI 评审、无障碍检查、设计审计和体验复查。', ['第三方']),
  skill('vercel-react-best-practices',
    'React and Next.js performance optimization guidelines from Vercel Engineering. Use when writing, reviewing, or refactoring React/Next.js code.',
    '编写、审查或优化 React 与 Next.js 应用时的性能实践指南。',
    '来自 Vercel 工程团队的 React 与 Next.js 性能优化指南，适用于组件开发、数据获取、打包优化和性能重构。', ['审查']),
  skill('security-best-practices',
    'Perform language and framework specific security best-practice reviews and suggest improvements. Trigger only when the user explicitly requests security best practices guidance or a security review.',
    '审查 Python、JavaScript、TypeScript、Go 代码的安全风险并提出建议。',
    '针对 Python、JavaScript/TypeScript、Go 做语言和框架层面的安全最佳实践审查；仅在用户明确要求安全建议或安全审查时触发。', ['第三方']),
  skill('newapi-image',
    '通过用户自己的 New API 站点生成图片或按参考图改图。用户说“画一张、生图、出海报、出概念图、改图、按这张图调整、生成图片”时使用本技能。',
    '通过你配置的 New API 站点调用图片模型，生成或按参考图修改图片。',
    '通过用户自己的 New API 站点生成图片或按参考图改图。用户说“画一张、生图、出海报、出概念图、改图、按这张图调整、生成图片”时使用本技能。', ['自建']),
  skill('anysearch',
    'Real-time search engine supporting web search, vertical domain search, parallel batch search, and URL content extraction.',
    '实时联网搜索并提取网页正文，也支持垂直领域搜索和批量并行查询。',
    '实时搜索引擎，支持网页搜索、垂直领域搜索、批量并行搜索和网页正文提取。', ['第三方', '搜索']),
  skill('find-skills',
    'Helps users discover and install agent skills when they ask how to do X, want to find a skill, or express interest in extending capabilities.',
    '不知道某个需求有没有现成 Skill 时，帮助搜索候选并安装合适的 Skill。',
    '当用户想知道某个需求有没有现成 Skill，或希望扩展助手能力时，帮助发现和安装 Agent Skill。', ['第三方']),
  skill('design',
    'Comprehensive design skill: brand identity, design tokens, UI styling, logo generation, HTML presentations, banner design.',
    '用于品牌视觉、Logo、CIP、海报、PPT、图标和社媒图等综合设计工作。',
    '综合设计 Skill：品牌识别、设计令牌、UI 样式、Logo/CIP、HTML 演示、Banner、图标和社交媒体图片等。', ['设计', '第三方']),
  skill('slides',
    'Create strategic HTML presentations with Chart.js, design tokens, responsive layouts, copywriting formulas, and contextual slide strategies.',
    '生成可用浏览器打开的 HTML 演示文稿，包含设计排版、图表和文案结构。',
    '生成策略导向的 HTML 演示文稿，使用 Chart.js、设计令牌、响应式布局和文案结构。', ['第三方']),
  skill('lark-workflow-standup-report',
    '日程待办摘要：编排 calendar +agenda 和 task +get-my-tasks，生成指定日期的日程与未完成任务摘要。适用于了解今天/明天/本周的安排。',
    '汇总指定日期的飞书日程和未完成任务，生成一份工作摘要。',
    '日程待办摘要：编排飞书 calendar +agenda 和 task +get-my-tasks，生成指定日期的日程与未完成任务摘要。适用于了解今天、明天或本周的安排。', ['飞书']),
  skill('lark-workflow-meeting-summary',
    '汇总指定时间范围内的会议纪要，生成结构化报告。',
    '汇总指定时间范围的会议纪要，生成结构化报告。',
    '汇总指定时间范围内的会议纪要和纪要生成工作流，输出结构化报告。', ['飞书']),
  skill('grill-me',
    'A relentless interview to sharpen a plan or design.',
    '通过持续追问打磨你的计划或设计',
    'grill-me 提供一场不松懈的追问式访谈，帮你发现计划或设计中的薄弱点并将其打磨得更扎实。', ['第三方']),
  skill('grilling',
    'Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking.',
    '用连续追问压力测试用户的计划、决策或想法。',
    '用连续追问压力测试用户的计划、决策或想法。', ['第三方']),
  skill('vue-best-practices',
    'MUST be used for Vue.js tasks. Covers Vue 3, SSR, Volar, vue-tsc. Load for any Vue, .vue files, Vue Router, Pinia, or Vite with Vue work.',
    'Vue 3 项目优先用组合式 API、<script setup> 和 TypeScript。',
    '用于 Vue.js 项目，优先使用 Composition API、<script setup> 和 TypeScript，覆盖 Vue 3、SSR、Volar 与 vue-tsc；适用于 Vue 组件、Vue Router、Pinia 或 Vite。', ['第三方']),
  skill('ui-styling',
    'Create beautiful, accessible user interfaces with shadcn/ui components and Tailwind CSS.',
    '用 shadcn/ui 和 Tailwind CSS 构建无障碍界面。',
    '用 shadcn/ui 和 Tailwind CSS 构建无障碍界面，支持组件、主题与响应式布局。', ['设计', '第三方']),
  skill('unslop-anything',
    'Find and fix AI-generated look UI and UX in web apps. Use when asked to review, audit, critique, or polish UI.',
    '找出网页或移动应用中像 AI 模板的视觉和交互，并给出改进建议。',
    '检查移动端和网页界面中模板化、AI 味的视觉与交互，并给出改进；覆盖常见 Web 与移动技术栈。', ['第三方', '设计', '审查']),
  skill('brand',
    'Brand voice, visual identity, asset management, design systems. Activate for branded design work.',
    '品牌语气、视觉识别和资产管理，用于品牌设计。',
    '品牌语气、视觉识别和资产管理，适用于品牌设计工作。', ['第三方', '设计']),
  skill('untagged-note',
    'Personal scratchpad notes kept outside the shared catalog.',
    '用于保存零散便签的本地 Skill。',
    '用于保存零散便签的本地 Skill。', []),
];

const namesFor = (query, options = {}) => api
  .rankSkills(catalog, query, { tags, language: 'zh', filter: 'all', ...options })
  .map(skill => skill.name);

test('search normalization, cleanup, aliases and tokenization are deterministic', () => {
  assert.equal(api.normalizeSearchText('Ｎｅｘｔ．ｊｓ　性能'), 'next.js 性能');
  assert.equal(api.cleanupSearchPhrase(api.normalizeSearchText('帮我写一份周报')), '周报');
  assert.equal(api.cleanupSearchPhrase(api.normalizeSearchText('生成海报')), '海报');
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.searchTokensFor(api.normalizeSearchText('飞书表格')))),
    { tokens: ['飞书', '表格'], fuzzy: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.searchTokensFor(api.normalizeSearchText('PPT模板')))),
    { tokens: ['ppt', '模板'], fuzzy: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(api.searchTokensFor(api.normalizeSearchText('Next.js 性能')))),
    { tokens: ['next.js', '性能'], fuzzy: false },
  );
});

test('representative queries put an applicable skill first', () => {
  const cases = [
    ['电子表格', ['lark-sheets']],
    ['飞书表格', ['lark-sheets']],
    ['飞书 表格', ['lark-sheets']],
    ['生成海报', ['design', 'banner-design']],
    ['架构图', ['archify']],
    ['检查网页可访问性', ['web-design-guidelines']],
    ['React 性能', ['vercel-react-best-practices']],
    ['审查 React 性能', ['vercel-react-best-practices']],
    ['安全审查', ['security-best-practices']],
    ['找现成 skill', ['find-skills']],
    ['会议纪要', ['lark-workflow-meeting-summary']],
    ['图片生成', ['newapi-image']],
    ['搜索 网页正文', ['anysearch']],
    ['品牌 logo', ['brand', 'design']],
    ['html ppt', ['design', 'slides']],
    ['Vue 组件', ['vue-best-practices', 'ui-styling']],
    ['图片', ['newapi-image']],
    ['搜索', ['anysearch']],
    ['审查', ['security-best-practices', 'unslop-anything', 'vercel-react-best-practices', 'web-design-guidelines']],
    ['拷问计划', ['grilling', 'grill-me', 'grill-with-docs']],
    ['写周报', ['lark-workflow-standup-report']],
  ];
  for (const [query, accepted] of cases) {
    const top = namesFor(query)[0];
    assert.ok(accepted.includes(top), `${query}：期望 ${accepted.join('/')} 之一排第一，实际 ${top || '(无结果)'}`);
  }
});

test('full phrase matches outrank scattered tokens; product names are not split', () => {
  assert.equal(namesFor('next.js')[0], 'vercel-react-best-practices');
  assert.equal(namesFor('React 性能')[0], 'vercel-react-best-practices');
  assert.equal(namesFor('Next.js 性能')[0], 'vercel-react-best-practices');
  // Both skills contain "飞书" and "表格"; lark-sheets is about the table
  // itself and must lead, while lark-base still matches as a related tool.
  const feishuSheets = Array.from(namesFor('飞书表格'));
  assert.equal(feishuSheets[0], 'lark-sheets');
  assert.deepEqual(feishuSheets.slice(0, 2).sort(), ['lark-base', 'lark-sheets'].sort());
});

test('tag names participate in ranking and help disambiguate specialized skills', () => {
  assert.equal(namesFor('设计')[0], 'design');
  assert.equal(namesFor('搜索')[0], 'anysearch');
  const tagged = namesFor('性能', { tags: [...tags, { id: 'tag-x', name: '性能', builtin: false }] });
  assert.equal(tagged[0], 'vercel-react-best-practices');
});

test('negated clauses do not count as positive evidence', () => {
  assert.equal(api.positiveSearchIncludes('表格或 Base 内部数据操作不在本 skill。', '表格'), false);
  assert.equal(api.positiveSearchIncludes('审阅文档。不适用于仪表盘。', '仪表盘'), false);
  assert.equal(api.positiveSearchIncludes('This tool is not for spreadsheets. Use for tables.', 'spreadsheets'), false);
  assert.equal(api.positiveSearchIncludes('This tool is not for spreadsheets. Use for tables.', 'tables'), true);
});

test('tag filter is applied before ranking, while empty and unmatched queries preserve catalog order', () => {
  const original = catalog.map(skill => skill.name);
  const snapshot = JSON.stringify(catalog);

  // vm-created arrays have a different realm prototype, so compare copies.
  assert.deepEqual(Array.from(namesFor('')), original);
  assert.deepEqual(Array.from(namesFor('   ')), original);
  assert.deepEqual(Array.from(namesFor('不存在的技能名称xyz')), []);
  assert.deepEqual(Array.from(namesFor('   ', { filter: 'untagged' })), ['untagged-note']);

  const feishu = namesFor('表格', { filter: 'tag-feishu' });
  assert.ok(feishu.length > 0);
  assert.ok(feishu.every(name => catalog.find(skill => skill.name === name).tagIds.includes('tag-feishu')));
  assert.equal(feishu[0], 'lark-sheets');

  assert.equal(JSON.stringify(catalog), snapshot, 'rankSkills 不应修改传入的 Skill 或标签对象');
});

test('search falls back to original descriptions when a language translation is absent', () => {
  const monolingual = [
    skill('english-only', 'Search invoices and receipts offline.', undefined, undefined, [], { translations: {} }),
    skill('billing', 'Review invoices and payments.', undefined, undefined, [], { translations: {} }),
  ];
  const first = api.rankSkills(monolingual, 'invoices', { tags, language: 'zh', filter: 'all' })[0];
  assert.equal(first.name, 'english-only');
});
