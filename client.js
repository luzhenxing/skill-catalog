window.__ModuleLoader__.load({
  id: '@local/skill-catalog',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const listeners = new Set();
    let active = null;
    const publish = next => { active = next; for (const listener of listeners) listener(); };
    const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
    const view = () => active;
    function createDraftSkillController() {
      const records = new Map();
      const valid = (record, input, actions) => !!record && record.actions === actions && !!input && !input.claim &&
        input.draftRev === record.draftRev && typeof input.draft === 'string' && input.draft.startsWith(record.prefix);
      const selected = (sessionId, input, actions) => valid(records.get(sessionId), input, actions) ? records.get(sessionId).names.slice() : [];
      function add(sessionId, name, input, actions) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !input || input.claim || typeof input.draft !== 'string') return 'unsafe';
        const record = records.get(sessionId);
        const names = valid(record, input, actions) ? record.names : [];
        if (names.includes(name)) return 'duplicate';
        if (!actions?.captureInsertion || !actions?.insertText) return 'changed';
        const span = actions.captureInsertion();
        if (span.draftRev !== input.draftRev) return 'changed';
        const token = `/${name} `;
        if (!actions.insertText(token, { ...span, start: 0, end: 0 })) return 'changed';
        records.set(sessionId, { names: [name, ...names], prefix: token + (names.length ? record.prefix : ''), draftRev: span.draftRev + 1, actions });
        return 'added';
      }
      function remove(sessionId, name, input, actions) {
        const record = records.get(sessionId);
        if (!valid(record, input, actions) || !record.names.includes(name) || !actions?.captureInsertion || !actions?.insertText) return 'unsafe';
        const tokens = record.names.map(item => `/${item} `);
        const index = record.names.indexOf(name);
        const start = tokens.slice(0, index).join('').length;
        const end = start + tokens[index].length;
        const span = actions.captureInsertion();
        if (span.draftRev !== input.draftRev || !actions.insertText('', { ...span, start, end })) return 'changed';
        const names = record.names.filter(item => item !== name);
        if (names.length) records.set(sessionId, { names, prefix: tokens.filter((_, i) => i !== index).join(''), draftRev: span.draftRev + 1, actions });
        else records.delete(sessionId);
        return 'removed';
      }
      return { add, remove, selected, reconcile(sessionId, input, actions) {
        const record = records.get(sessionId);
        if (record && (record.actions !== actions || (input && input.draft === '' && input.draftRev !== record.draftRev))) records.delete(sessionId);
      }, clear(sessionId) { records.delete(sessionId); } };
    }
    async function readJsonResponse(response) {
      // A proxy or expired login can answer with an empty or HTML error page.
      // Parse those as a handled failure instead of surfacing a JSON SyntaxError.
      if (typeof response.text === 'function') {
        const text = await response.text();
        if (!text.trim()) return { valid: false, value: null };
        try { return { valid: true, value: JSON.parse(text) }; }
        catch { return { valid: false, value: null }; }
      }
      try { return { valid: true, value: await response.json() }; }
      catch { return { valid: false, value: null }; }
    }
    async function requestSetMark(sessionId, identityKey, mark, signal, fetcher = fetch) {
      const query = 'sessionId=' + encodeURIComponent(sessionId) + '&identity=' + encodeURIComponent(identityKey) + '&mark=' + encodeURIComponent(mark);
      const response = await fetcher('/skill-catalog/api/marks?' + query, { method: 'POST', credentials: 'same-origin', headers: { 'x-skill-catalog-request': 'mark' }, signal });
      const result = await readJsonResponse(response);
      if (!response.ok) throw new Error(result.valid && typeof result.value?.error === 'string' && result.value.error ? result.value.error : 'Source mark request failed');
      if (!result.valid) throw new Error('Source mark response was not valid JSON');
      return result.value;
    }
    async function requestSummaryBatch(sessionId, signal, fetcher = fetch) {
      const response = await fetcher('/skill-catalog/api/summaries?sessionId=' + encodeURIComponent(sessionId), { method: 'POST', credentials: 'same-origin', headers: { 'x-skill-catalog-request': 'summarize' }, signal });
      const result = await readJsonResponse(response);
      if (!response.ok) {
        const error = new Error(result.valid && typeof result.value?.error === 'string' && result.value.error ? result.value.error : 'Summary request failed');
        if (result.valid && typeof result.value?.code === 'string') error.code = result.value.code;
        throw error;
      }
      if (!result.valid) throw new Error('Summary response was not valid JSON');
      return result.value;
    }
    function createSummaryController() {
      let generation = 0;
      let inFlight = false;
      const validResult = result => !!result?.catalog && Array.isArray(result.catalog.skills) && !!result.summaries &&
        Number.isInteger(result.summaries.processed) && result.summaries.processed >= 0 && result.summaries.processed <= 5 &&
        Number.isSafeInteger(result.summaries.remaining) && result.summaries.remaining >= 0 &&
        (result.summaries.stoppedReason === undefined || typeof result.summaries.stoppedReason === 'string') &&
        (result.summaries.failedName === undefined || typeof result.summaries.failedName === 'string');
      return {
        pending: () => inFlight,
        cancel() { generation++; inFlight = false; },
        async run(sessionId, revision, request, stillCurrent, notify, initialRemaining) {
          if (inFlight) return;
          const token = ++generation;
          inFlight = true;
          let completed = 0;
          let remaining = Number.isSafeInteger(initialRemaining) && initialRemaining >= 0 ? initialRemaining : null;
          let lastResult = null;
          notify(null, { phase: 'pending', sessionId, revision, completed, remaining });
          try {
            // The server persists one validated batch per request. Continue
            // until everything is filled or the server reports a stop reason.
            for (let round = 0; round < 50; round++) {
              if (token !== generation || !stillCurrent()) return;
              const result = await request();
              if (token !== generation || !stillCurrent()) return;
              if (!validResult(result)) throw new Error('Invalid summary response');
              lastResult = result;
              completed += result.summaries.processed;
              remaining = result.summaries.remaining;
              const { stoppedReason, failedName } = result.summaries;
              if (remaining === 0 || stoppedReason || result.summaries.processed === 0) {
                notify(result, { phase: 'done', sessionId, revision, completed, remaining, ...(stoppedReason ? { stoppedReason } : {}), ...(failedName ? { failedName } : {}) });
                return;
              }
              notify(result, { phase: 'progress', sessionId, revision, completed, remaining });
            }
            if (token === generation && stillCurrent()) notify(lastResult, { phase: 'done', sessionId, revision, completed, remaining: Number.isSafeInteger(remaining) ? remaining : 0, stoppedReason: 'budget' });
          } catch (error) {
            if (token === generation && stillCurrent()) notify(null, { phase: 'error', sessionId, revision, completed, remaining, error: error.message, ...(typeof error?.code === 'string' ? { errorCode: error.code } : {}) });
          } finally {
            if (token === generation) inFlight = false;
          }
        },
      };
    }
    const draftSkills = createDraftSkillController();
    const sourceNames = {
      zh: { bundled: 'DSH 内置', 'project-dsh': '项目 .dsh', 'project-agents': '项目 .agents', 'user-dsh': '用户 .dsh', 'user-agents': '用户 .agents', runtime: '运行时', custom: '自定义目录' },
      en: { bundled: 'DSH built-in', 'project-dsh': 'Project .dsh', 'project-agents': 'Project .agents', 'user-dsh': 'User .dsh', 'user-agents': 'User .agents', runtime: 'Runtime', custom: 'Custom directory' },
    };
    const copy = {
      zh: { title: 'Skill 列表', subtitle: '当前会话可用 · 来源与使用方式一目了然', close: '关闭 Skill 列表', search: '搜索名称、用途或来源', all: '全部', self: '我创建的', 'third-party': '第三方安装', unconfirmed: '来源未确认', bundled: 'DSH 内置', loading: '正在读取…', refresh: '↻ 刷新', incomplete: '列表可能不完整：有提供者未能完成发现，请刷新重试。', emptyMatch: '没有匹配的 Skill', emptyCatalog: '此会话没有找到 Skill', explain: '说明', detail: '功能说明', descriptionEmpty: '暂无描述', applicable: '适用：', use: '使用', unavailable: '不可手动调用', mark: '手动标记来源…', automatic: '使用自动分类', how: '如何使用', body: 'Skill 原文', bodyEmpty: '暂无正文', detailLoading: '读取说明中…', original: '以下为 Skill 原文，未翻译', fallback: '暂无中文翻译 · 显示原文', partial: '部分内容暂无中文翻译 · 保留原文', englishMissing: '暂无英文摘要 · 显示原文', evidence: '来源依据：', manualEvidence: '已手动标记来源分类；', unknownSource: '未知来源', footer: '仅能取消本插件加入且位置可核验的 Skill；手输或编辑过的请在输入框删除。安装来源读取自本机 skills 锁文件并核对目录哈希；手动标记会保存到本机 DSH 数据目录；正文保持原文。', saved: '来源标记已保存', saveError: '来源标记保存失败，请重试', inputError: '当前会话的输入框不可用，请切回对话后重试。', duplicate: '该 Skill 已加入当前草稿。', cancel: '取消', cancelled: '已从当前草稿移除所选 Skill。', unsafe: '草稿或选中状态已变化，无法安全定位这个 Skill；请在输入框手动编辑。', changed: '草稿正在发送或已变化，请重试；原有内容没有被覆盖。' },
      en: { title: 'Skills', subtitle: 'Available in this session · source and usage at a glance', close: 'Close skill list', search: 'Search names, purposes or sources', all: 'All', self: 'Created by me', 'third-party': 'Third-party install', unconfirmed: 'Source unconfirmed', bundled: 'DSH built-in', loading: 'Loading…', refresh: '↻ Refresh', incomplete: 'The list may be incomplete: some providers did not finish discovery. Refresh to retry.', emptyMatch: 'No matching skills', emptyCatalog: 'No skills found for this session', explain: 'Details', detail: 'What it does', descriptionEmpty: 'No description', applicable: 'When to use: ', use: 'Use', unavailable: 'Not user-invocable', mark: 'Mark source…', automatic: 'Use automatic category', how: 'How to use', body: 'Original skill text', bodyEmpty: 'No content', detailLoading: 'Loading details…', original: 'Original skill text (not translated)', fallback: 'No Chinese translation · showing original text', partial: 'Some fields have no Chinese translation · showing original text', englishMissing: 'No English summary · showing original text', evidence: 'Source evidence: ', manualEvidence: 'Source category manually marked; ', unknownSource: 'Unknown source', footer: 'Only skills inserted by this plugin at a verifiable location can be cancelled; edit manually typed or changed tokens in the composer. Install sources come from the local skills lock file and are checked against folder hashes; manual marks are stored in local DSH data; bodies retain their original language.', saved: 'Source mark saved', saveError: 'Could not save the source mark. Try again.', inputError: 'This session’s composer is unavailable. Switch to the conversation and retry.', duplicate: 'This skill is already in the draft.', cancel: 'Cancel', cancelled: 'Removed the selected skill from the current draft.', unsafe: 'The draft or selection changed, so this skill cannot be safely located. Edit it in the composer instead.', changed: 'The draft changed or is being sent. Retry; existing content was not replaced.' },
    };
    Object.assign(copy.zh, { installedFrom: '安装来源：', installedAt: '安装时间：', modifiedAfterInstall: '安装后已修改', markFailed: '来源标记保存失败，请重试' });
    Object.assign(copy.en, { installedFrom: 'Installed from: ', installedAt: 'Installed: ', modifiedAfterInstall: 'Modified after install', markFailed: 'Could not save the source mark. Try again.' });
    Object.assign(copy.zh, { completeSummaries: '补完说明', stopSummarizing: '停止', summarizing: '正在调用大模型补全说明…', summaryProgress: '已补全 {completed} 项，正在继续处理剩余 {remaining} 项…', summaryDone: '已补全 {completed} 项说明。', summaryUpToDate: '所有 Skill 都已有说明。', summaryCancelled: '已停止补全，本次完成 {completed} 项，剩余 {remaining} 项。', summaryStopped: '本次补全 {completed} 项，剩余 {remaining} 项未完成，可稍后重试。', summaryFailed: '“{name}”生成失败；本次已补全 {completed} 项，剩余 {remaining} 项，可稍后重试。', summaryError: '补全说明失败，请稍后重试。', summaryNoModel: '当前会话没有可用模型，无法补全说明。', summaryConflicts: '另有 {count} 个同名但原文不同的 Skill；说明 JSON 按名称保存，因此未自动补全。' });
    Object.assign(copy.en, { completeSummaries: 'Complete descriptions', stopSummarizing: 'Stop', summarizing: 'Asking the model for descriptions…', summaryProgress: 'Completed {completed}; continuing with {remaining} remaining…', summaryDone: 'Completed {completed} descriptions.', summaryUpToDate: 'Every skill already has a description.', summaryCancelled: 'Stopped after completing {completed}; {remaining} remain.', summaryStopped: 'Completed {completed}; {remaining} remain. Try again later.', summaryFailed: '“{name}” failed; completed {completed} and {remaining} remain. Try again later.', summaryError: 'Could not complete descriptions. Try again later.', summaryNoModel: 'No model is available for this session.', summaryConflicts: '{count} same-name skill(s) have different source text and were not auto-filled because the JSON is keyed by name.' });
    const identity = skill => JSON.stringify([skill.provider, skill.source, skill.path ?? skill.resourceBase ?? null, skill.name]);
    const category = skill => {
      if (skill.source === 'bundled' || skill.provenance?.kind === 'bundled') return 'bundled';
      if (skill.sourceMark === 'self' || skill.sourceMark === 'third-party') return skill.sourceMark;
      return skill.provenance?.kind === 'third-party' ? 'third-party' : 'unconfirmed';
    };
    const hasChinese = text => {
      const han = (String(text || '').match(/[\p{Script=Han}]/gu) || []).length;
      const latin = (String(text || '').match(/[a-z]/gi) || []).length;
      return han >= 5 || (han >= 2 && han >= latin);
    };
    const summary = (skill, language) => {
      const original = { description: skill.description, whenToUse: skill.whenToUse };
      if (language === 'en') return { brief: original.description, ...original, languageNotice: [original.description, original.whenToUse].some(hasChinese) ? 'englishMissing' : null };
      const translation = skill.translations?.zh;
      const descriptionTranslated = typeof translation?.description === 'string' && !!translation.description.trim();
      const briefTranslated = typeof translation?.brief === 'string' && !!translation.brief.trim();
      const whenTranslated = typeof translation?.whenToUse === 'string' && !!translation.whenToUse.trim();
      const description = descriptionTranslated ? translation.description : original.description;
      const brief = briefTranslated ? translation.brief : description;
      const whenToUse = whenTranslated ? translation.whenToUse : original.whenToUse;
      const fields = [[description, descriptionTranslated], [whenToUse, whenTranslated]].filter(([text]) => !!text);
      if (brief !== description) fields.push([brief, briefTranslated]);
      const localized = fields.filter(([text, explicit]) => explicit || hasChinese(text)).length;
      return { brief, description, whenToUse, languageNotice: localized === fields.length ? null : localized ? 'partial' : 'fallback' };
    };
    const safeEvidence = skill => {
      const evidence = skill.provenance?.evidence;
      return typeof evidence === 'string' && !/(?:[A-Za-z]:[\\/]|\/Users\/|\/home\/|\\\\|file:\/\/)/i.test(evidence) ? evidence : '';
    };
    const safeInstallUrl = value => {
      if (typeof value !== 'string' || value.length > 2048) return '';
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
      } catch { return ''; }
    };
    if (typeof require.__skillCatalogTest === 'function') require.__skillCatalogTest(createDraftSkillController, { requestSetMark, requestSummaryBatch, createSummaryController, readJsonResponse, getJson, category, safeInstallUrl });
    function Icon() {
      // Lucide book-open-check v1.69.0 (ISC); see README for source and license notice.
      return h('svg', { viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 5v16' }),
        h('path', { d: 'm16 12 2 2 4-4' }),
        h('path', { d: 'M22 6V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2h4.001A2 2 0 0022 17v-1.344' }));
    }
    function Trigger({ sessionId, inputActions, useInput }) {
      const input = useInput(snapshot => snapshot);
      const state = React.useSyncExternalStore(subscribe, view, view);
      React.useEffect(() => {
        draftSkills.reconcile(sessionId, input, inputActions);
        if (view()?.sessionId === sessionId && (view()?.input !== input || view()?.inputActions !== inputActions)) publish({ sessionId, inputActions, input });
      }, [sessionId, inputActions, input]);
      React.useEffect(() => () => { if (view()?.sessionId === sessionId) publish(null); }, [sessionId]);
      return h('button', { type: 'button', className: 'sc-trigger' + (state?.sessionId === sessionId ? ' sc-trigger-on' : ''),
        title: '当前会话的 Skill', 'aria-label': '打开当前会话 Skill 列表', 'aria-expanded': state?.sessionId === sessionId,
        onClick: () => publish(state?.sessionId === sessionId ? null : { sessionId, inputActions, input }) }, h(Icon), h('span', null, 'Skills'));
    }
    async function getJson(sessionId, name, signal, fetcher = fetch) {
      const url = '/skill-catalog/api?sessionId=' + encodeURIComponent(sessionId) + (name ? '&detail=' + encodeURIComponent(name) : '');
      const response = await fetcher(url, { credentials: 'same-origin', signal });
      const parsed = await readJsonResponse(response);
      if (!response.ok) throw new Error(parsed.valid && typeof parsed.value?.error === 'string' && parsed.value.error ? parsed.value.error : `请求失败 (${response.status})`);
      if (!parsed.valid) throw new Error(`响应格式错误 (${response.status})`);
      return parsed.value;
    }
    function Drawer() {
      const activeSession = React.useSyncExternalStore(subscribe, view, view);
      const [catalog, setCatalog] = React.useState(null);
      const [detail, setDetail] = React.useState({ sessionId: null, items: {} });
      const [search, setSearch] = React.useState('');
      const [language, setLanguage] = React.useState('zh');
      const [filter, setFilter] = React.useState('all');
      const [error, setError] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [loading, setLoading] = React.useState(false);
      const [markBusy, setMarkBusy] = React.useState(false);
      const [revision, refresh] = React.useReducer(n => n + 1, 0);
      const [summaryState, setSummaryState] = React.useState(null);
      const markInFlight = React.useRef(false);
      const summaryController = React.useRef(null);
      if (!summaryController.current) summaryController.current = createSummaryController();
      const summaryAbort = React.useRef(null);
      const requestController = React.useRef(null);
      const detailController = React.useRef(null);
      const detailRequestSeq = React.useRef(new Map());
      const dialogRef = React.useRef(null);
      React.useEffect(() => {
        if (!activeSession) { setSummaryState(null); return; }
        const sessionId = activeSession.sessionId;
        const controller = new AbortController();
        markInFlight.current = false; setMarkBusy(false);
        summaryController.current.cancel(); summaryAbort.current?.abort(); summaryAbort.current = null; setSummaryState(null);
        requestController.current = controller;
        detailController.current?.abort();
        detailController.current = new AbortController();
        detailRequestSeq.current.clear();
        setLoading(true); setCatalog(null); setDetail({ sessionId, revision, items: {} }); setError(''); setNotice(''); setSearch('');
        getJson(sessionId, null, controller.signal).then(data => {
          if (!controller.signal.aborted && view()?.sessionId === sessionId) setCatalog({ sessionId, revision, ...data });
        }).catch(e => { if (!controller.signal.aborted && view()?.sessionId === sessionId) setError(e.message); }).finally(() => { if (!controller.signal.aborted && view()?.sessionId === sessionId) setLoading(false); });
        return () => { controller.abort(); detailController.current?.abort(); markInFlight.current = false; summaryController.current.cancel(); summaryAbort.current?.abort(); if (requestController.current === controller) requestController.current = null; };
      }, [activeSession?.sessionId, revision]);
      React.useEffect(() => {
        if (!activeSession) return;
        const previousFocus = document.activeElement;
        const dialog = dialogRef.current;
        dialog?.querySelector('.sc-close')?.focus();
        const key = event => {
          if (event.key === 'Escape') { event.preventDefault(); publish(null); return; }
          if (event.key !== 'Tab' || !dialog) return;
          const focusables = [...dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(element => element.getClientRects().length);
          if (!focusables.length) { event.preventDefault(); dialog.focus(); return; }
          const first = focusables[0], last = focusables.at(-1);
          if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
        };
        window.addEventListener('keydown', key);
        return () => { window.removeEventListener('keydown', key); if (previousFocus?.isConnected) previousFocus.focus(); };
      }, [activeSession?.sessionId]);
      if (!activeSession) return null;
      const t = copy[language];
      function summarizeMissing() {
        const sessionId = activeSession.sessionId;
        const pending = catalog?.summary?.pending;
        if (!catalog || catalog.sessionId !== sessionId || catalog.revision !== revision || loading || !catalog.complete || !Number.isSafeInteger(pending) || pending <= 0 || summaryController.current.pending() || markInFlight.current || view()?.sessionId !== sessionId) return;
        const controller = new AbortController();
        summaryAbort.current = controller;
        summaryController.current.run(sessionId, revision,
          () => requestSummaryBatch(sessionId, controller.signal),
          () => !controller.signal.aborted && view()?.sessionId === sessionId && !requestController.current?.signal.aborted,
          (result, state) => {
            setSummaryState({ ...state, sessionId, revision });
            if (result) {
              setCatalog({ sessionId, revision, ...result.catalog });
              setDetail({ sessionId, revision, items: {} });
            }
          }, pending).finally(() => { if (summaryAbort.current === controller) summaryAbort.current = null; });
      }
      function stopSummaries() {
        if (!summaryController.current.pending()) return;
        summaryController.current.cancel();
        summaryAbort.current?.abort();
        summaryAbort.current = null;
        setSummaryState(prev => prev && prev.sessionId === activeSession.sessionId && prev.revision === revision ? { ...prev, phase: 'done', stoppedReason: 'cancelled' } : prev);
      }
      function refreshCatalog() {
        summaryController.current.cancel(); summaryAbort.current?.abort(); summaryAbort.current = null; setSummaryState(null);
        refresh();
      }
      async function mark(skill, value) {
        const sessionId = activeSession.sessionId;
        if (skill.source === 'bundled' || skill.provenance?.kind === 'bundled' || markInFlight.current) return;
        if (!catalog || catalog.sessionId !== sessionId || catalog.revision !== revision || view()?.sessionId !== sessionId) return;
        if (!['', 'self', 'third-party'].includes(value)) return;
        const controller = requestController.current;
        if (!controller || controller.signal.aborted) return;
        markInFlight.current = true;
        setMarkBusy(true);
        setNotice(''); setError('');
        try {
          const data = await requestSetMark(sessionId, identity(skill), value, controller.signal);
          if (controller.signal.aborted || view()?.sessionId !== sessionId) return;
          if (!data || !Array.isArray(data.skills)) throw new Error('Invalid source mark response');
          setCatalog({ sessionId, revision, ...data });
          setNotice(t.saved);
        } catch (e) {
          if (!controller.signal.aborted && view()?.sessionId === sessionId) { setNotice(''); setError(t.markFailed); }
        } finally {
          if (!controller.signal.aborted) {
            markInFlight.current = false;
            if (view()?.sessionId === sessionId) setMarkBusy(false);
          }
        }
      }
      async function expand(skill) {
        if (!catalog || catalog.sessionId !== activeSession.sessionId || catalog.revision !== revision) return;
        const sessionId = activeSession.sessionId;
        const requestKey = `${sessionId}:${revision}:${skill.name}`;
        const requestSeq = (detailRequestSeq.current.get(requestKey) || 0) + 1;
        detailRequestSeq.current.set(requestKey, requestSeq);
        if (detail.sessionId === sessionId && detail.revision === revision && detail.items[skill.name]) {
          setDetail(prev => prev.sessionId === sessionId && prev.revision === revision ? { ...prev, items: { ...prev.items, [skill.name]: null } } : prev);
          return;
        }
        const controller = detailController.current || new AbortController();
        detailController.current = controller;
        setDetail(prev => ({ sessionId, revision, items: { ...(prev.sessionId === sessionId && prev.revision === revision ? prev.items : {}), [skill.name]: { loading: true } } }));
        try {
          const result = await getJson(sessionId, skill.name, controller.signal);
          if (!controller.signal.aborted && view()?.sessionId === sessionId && detailRequestSeq.current.get(requestKey) === requestSeq) setDetail(prev => prev.sessionId === sessionId && prev.revision === revision ? { ...prev, items: { ...prev.items, [skill.name]: result } } : prev);
        } catch (e) {
          if (!controller.signal.aborted && view()?.sessionId === sessionId && detailRequestSeq.current.get(requestKey) === requestSeq) setDetail(prev => prev.sessionId === sessionId && prev.revision === revision ? { ...prev, items: { ...prev.items, [skill.name]: { error: e.message } } } : prev);
        }
      }
      function use(skill) {
        if (!skill.canUse || catalog?.sessionId !== activeSession.sessionId || catalog.revision !== revision || view()?.sessionId !== activeSession.sessionId) return;
        const { inputActions, input } = activeSession;
        if (!inputActions || !input) { setError(t.inputError); return; }
        draftSkills.reconcile(activeSession.sessionId, input, inputActions);
        const result = draftSkills.add(activeSession.sessionId, skill.name, input, inputActions);
        if (result !== 'added') { setNotice(result === 'duplicate' ? t.duplicate : result === 'unsafe' ? t.unsafe : t.changed); return; }
        setError('');
        setNotice(language === 'zh' ? `已追加 /${skill.name}。可继续选其他 Skill，关闭抽屉后补充消息并发送；仅下一条生效。` : `Added /${skill.name}. You may select more skills, then add your message and send; this applies only to the next turn.`);
      }
      function cancel(name) {
        if (view()?.sessionId !== activeSession.sessionId) return;
        const result = draftSkills.remove(activeSession.sessionId, name, activeSession.input, activeSession.inputActions);
        if (result !== 'removed') { setNotice(result === 'unsafe' ? t.unsafe : t.changed); return; }
        setError(''); setNotice(t.cancelled);
      }
      const selectedSkills = draftSkills.selected(activeSession.sessionId, activeSession.input, activeSession.inputActions);
      const currentCatalog = catalog?.sessionId === activeSession.sessionId && catalog.revision === revision ? catalog : null;
      const currentDetail = detail.sessionId === activeSession.sessionId && detail.revision === revision ? detail.items : {};
      const skills = (currentCatalog?.skills || []).filter(skill => {
        const term = search.trim().toLocaleLowerCase();
        const kind = category(skill);
        const localized = summary(skill, language);
        return (!term || [skill.name, skill.description, skill.whenToUse, localized.brief, localized.description, localized.whenToUse, skill.source, skill.provenance?.install?.label].some(s => String(s || '').toLocaleLowerCase().includes(term))) && (filter === 'all' || kind === filter);
      });
      const btn = (label, click, className = 'sc-button', extra = {}) => h('button', { type: 'button', className, onClick: click, ...extra }, label);
      const currentSummary = summaryState?.sessionId === activeSession.sessionId && summaryState.revision === revision ? summaryState : null;
      const summaryPending = currentCatalog?.summary?.pending;
      const summaryAmbiguous = currentCatalog?.summary?.ambiguous || 0;
      const summaryBusy = currentSummary?.phase === 'pending' || currentSummary?.phase === 'progress';
      const summaryLabel = t.completeSummaries + (Number.isSafeInteger(summaryPending) && summaryPending > 0 ? ` (${summaryPending})` : '');
      let summaryMessage = '';
      let summaryAlert = false;
      if (currentSummary) {
        const { completed = 0, remaining = 0, stoppedReason, failedName } = currentSummary;
        if (currentSummary.phase === 'pending') summaryMessage = t.summarizing;
        else if (currentSummary.phase === 'progress') summaryMessage = t.summaryProgress.replace('{completed}', String(completed)).replace('{remaining}', String(remaining));
        else if (currentSummary.phase === 'error') {
          summaryMessage = currentSummary.errorCode === 'no-model' || currentSummary.errorCode === 'no-model-service' ? t.summaryNoModel : t.summaryError;
          summaryAlert = true;
        } else if (remaining === 0) summaryMessage = completed > 0 ? t.summaryDone.replace('{completed}', String(completed)) : t.summaryUpToDate;
        else if (stoppedReason === 'cancelled') summaryMessage = t.summaryCancelled.replace('{completed}', String(completed)).replace('{remaining}', String(remaining));
        else if (failedName) {
          summaryMessage = t.summaryFailed.replace('{name}', failedName).replace('{completed}', String(completed)).replace('{remaining}', String(remaining));
          summaryAlert = true;
        } else {
          summaryMessage = t.summaryStopped.replace('{completed}', String(completed)).replace('{remaining}', String(remaining));
          summaryAlert = ['aborted', 'incomplete'].includes(stoppedReason);
        }
      }
      if (!summaryMessage && summaryAmbiguous > 0) summaryMessage = t.summaryConflicts.replace('{count}', String(summaryAmbiguous));
      return h('div', { className: 'sc-layer' },
        h('div', { className: 'sc-backdrop', onClick: () => publish(null) }),
        h('aside', { className: 'sc-drawer', role: 'dialog', 'aria-modal': true, 'aria-label': t.title, tabIndex: -1, ref: dialogRef },
          h('header', { className: 'sc-header' }, h('div', null, h('div', { className: 'sc-eyebrow' }, 'WORKSPACE / SKILLS'), h('h2', null, t.title), h('p', null, t.subtitle)),
            h('div', { className: 'sc-header-actions' },
              h('div', { className: 'sc-language', role: 'group', 'aria-label': 'Language / 语言' }, ['zh', 'en'].map(value => btn(value === 'zh' ? '中文' : 'English', () => setLanguage(value), 'sc-language-button' + (language === value ? ' sc-language-active' : ''), { key: value, 'aria-pressed': language === value }))),
              btn('×', () => publish(null), 'sc-close', { 'aria-label': t.close }))),
          h('div', { className: 'sc-controls' },
            h('input', { className: 'sc-search', type: 'search', placeholder: t.search, value: search, onChange: e => setSearch(e.target.value), 'aria-label': t.search }),
            h('div', { className: 'sc-filters' }, ['all', 'self', 'third-party', 'unconfirmed', 'bundled'].map(key => btn(t[key], () => setFilter(key), 'sc-filter' + (filter === key ? ' sc-selected' : ''), { key, 'aria-pressed': filter === key })))),
          h('div', { className: 'sc-results' },
            h('div', { className: 'sc-count' }, h('span', null, loading ? t.loading : language === 'zh' ? `共 ${skills.length} 个 Skill` : `${skills.length} skills`), h('div', { className: 'sc-count-actions' },
              btn(summaryLabel, () => summarizeMissing(), 'sc-text-button', { disabled: !currentCatalog || !currentCatalog.complete || loading || !Number.isSafeInteger(summaryPending) || summaryPending <= 0 || summaryBusy || markBusy }),
              summaryBusy && btn(t.stopSummarizing, () => stopSummaries(), 'sc-text-button'),
              btn(t.refresh, () => refreshCatalog(), 'sc-text-button'))),
            summaryMessage && h('p', { className: summaryAlert ? 'sc-alert' : 'sc-notice', role: summaryAlert ? 'alert' : 'status' }, summaryMessage),
            error && h('p', { className: 'sc-alert', role: 'alert' }, error),
            notice && h('p', { className: 'sc-notice', role: 'status' }, notice),
            selectedSkills.length > 0 && h('div', { className: 'sc-draft-skills', 'aria-label': language === 'zh' ? '当前草稿中的 Skill' : 'Skills in the current draft' }, selectedSkills.map(name =>
              h('span', { className: 'sc-draft-skill', key: name }, `/${name}`, btn(t.cancel, () => cancel(name), 'sc-cancel', { 'aria-label': `${t.cancel} /${name}` })))),
            currentCatalog && !currentCatalog.complete && h('p', { className: 'sc-alert' }, t.incomplete),
            !loading && !error && !skills.length && h('div', { className: 'sc-empty' }, currentCatalog?.skills?.length ? t.emptyMatch : t.emptyCatalog),
            skills.map(skill => {
              const kind = category(skill);
              const localized = summary(skill, language);
              const open = currentDetail[skill.name];
              const evidence = safeEvidence(skill);
              const install = skill.provenance?.install;
              const installUrl = safeInstallUrl(install?.url);
              const installedAt = typeof install?.installedAt === 'string' && !Number.isNaN(Date.parse(install.installedAt)) ? new Date(install.installedAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US') : '';
              return h('article', { className: 'sc-card', key: identity(skill) },
                h('div', { className: 'sc-card-head' }, h('div', null, h('div', { className: 'sc-name' }, skill.name), h('div', { className: 'sc-origin' }, h('span', { className: 'sc-badge sc-' + kind }, t[kind]), ' · ', sourceNames[language][skill.source] || t.unknownSource)), btn(t.explain + ' ' + (open ? '⌃' : '⌄'), () => expand(skill), 'sc-text-button', { 'aria-expanded': !!open })),
                localized.languageNotice && h('p', { className: 'sc-language-note', role: 'status' }, t[localized.languageNotice]),
                h('p', { className: 'sc-description' }, localized.brief || t.descriptionEmpty),
                evidence && h('p', { className: 'sc-evidence' }, t.evidence + evidence),
                install && h('div', { className: 'sc-install' },
                  h('span', null, t.installedFrom),
                  installUrl ? h('a', { href: installUrl, target: '_blank', rel: 'noopener noreferrer' }, String(install.label || installUrl)) : h('span', null, String(install.label || '')),
                  installedAt && h('small', null, t.installedAt + installedAt),
                  skill.provenance?.modified === true && h('span', { className: 'sc-modified' }, t.modifiedAfterInstall)),
                skill.sourceMark && kind !== 'bundled' && h('p', { className: 'sc-evidence' }, t.manualEvidence),
                h('div', { className: 'sc-card-foot' },
                  skill.canUse ? btn(selectedSkills.includes(skill.name) ? t.duplicate : t.use, () => use(skill), 'sc-use', { disabled: selectedSkills.includes(skill.name) }) : h('span', { className: 'sc-unavailable' }, t.unavailable),
                  kind !== 'bundled' && h('select', { className: 'sc-select', value: skill.sourceMark === 'self' || skill.sourceMark === 'third-party' ? skill.sourceMark : '', disabled: markBusy, onChange: e => mark(skill, e.target.value), 'aria-label': `${t.mark} ${skill.name}` }, h('option', { value: '' }, t.automatic), h('option', { value: 'self' }, t.self), h('option', { value: 'third-party' }, t['third-party']))),
                open && h('div', { className: 'sc-detail' }, open.loading ? t.detailLoading : open.error ? open.error : h(React.Fragment, null,
                  language === 'zh' && localized.description && localized.description !== localized.brief && hasChinese(localized.description) && h(React.Fragment, null,
                    h('div', { className: 'sc-detail-label' }, t.detail), h('p', null, localized.description)),
                  localized.whenToUse && h('p', null, t.applicable + localized.whenToUse),
                  h('div', { className: 'sc-detail-label' }, t.how), h('p', null, skill.canUse ? (language === 'zh' ? `发送以 /${skill.name} 开头的消息即可在该轮使用；不会影响后续消息。` : `Start a message with /${skill.name} to use it for that turn only.`) : (language === 'zh' ? '此 Skill 不支持用户手动触发。' : 'This skill cannot be invoked manually.')),
                  h('div', { className: 'sc-detail-label' }, t.body), h('p', { className: 'sc-original-note' }, t.original), h('pre', null, open.body || t.bodyEmpty))));
            })),
          h('footer', { className: 'sc-footer' }, t.footer)));
    }
    const css = `
.sc-trigger{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:30px;height:30px;box-sizing:border-box;padding:0 8px;white-space:nowrap;font:inherit;font-size:13px;color:var(--dsw-alias-label-secondary);border:0;border-radius:8px;background:transparent;cursor:pointer}.sc-trigger svg{flex:none}.sc-trigger:hover,.sc-trigger-on{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.sc-layer{position:fixed;inset:0;z-index:1200;pointer-events:none;font-family:inherit;color:var(--dsw-alias-label-primary)}.sc-backdrop{position:absolute;inset:0;pointer-events:auto;background:rgba(18,23,35,.16)}.sc-drawer{position:absolute;right:0;top:0;bottom:0;width:min(480px,100vw);pointer-events:auto;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border-left:1px solid var(--dsw-alias-border-l1);box-shadow:-18px 0 48px rgba(15,20,35,.16)}
.sc-header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:32px 28px 22px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-header>div:first-child{min-width:0}.sc-eyebrow{color:var(--dsw-alias-brand-primary);font-size:12px;font-weight:700;letter-spacing:.17em}.sc-header h2{font-size:27px;font-weight:650;letter-spacing:-.035em;margin:9px 0 6px}.sc-header p{font-size:13px;color:var(--dsw-alias-label-secondary);margin:0}.sc-header-actions{display:flex;align-items:flex-start;gap:10px;flex-shrink:0}.sc-language{display:flex;gap:2px;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}.sc-language-button{padding:5px 7px;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}.sc-language-active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary);font-weight:650}.sc-trigger:focus-visible,.sc-language-button:focus-visible,.sc-filter:focus-visible,.sc-text-button:focus-visible,.sc-close:focus-visible,.sc-use:focus-visible,.sc-select:focus-visible,.sc-search:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.sc-close{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:26px;cursor:pointer;padding:0 4px}
.sc-controls{padding:18px 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-search{box-sizing:border-box;width:100%;height:38px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);border-radius:9px;padding:0 12px;font:inherit;font-size:14px;outline:none}.sc-search:focus,.sc-select:focus{border-color:var(--dsw-alias-brand-primary)}.sc-filters{display:flex;gap:6px;overflow-x:auto;padding-top:13px}.sc-filter{flex-shrink:0;padding:6px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}.sc-selected{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.sc-results{flex:1;overflow-y:auto;padding:18px 24px 32px}.sc-count{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary);font-size:13px;margin-bottom:14px}.sc-count-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px 12px}.sc-text-button{border:0;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:13px;cursor:pointer}.sc-text-button:disabled{opacity:.48;cursor:default}.sc-install{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:8px 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}.sc-install a{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}.sc-install small{font-size:11px}.sc-modified{padding:2px 6px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);font-weight:600}.sc-select:disabled{opacity:.6;cursor:default}.sc-alert,.sc-notice{padding:10px 12px;border-radius:8px;font-size:13px;background:var(--dsw-alias-bg-layer-2)}.sc-alert{color:var(--dsw-alias-state-error-primary)}.sc-notice{color:var(--dsw-alias-brand-primary)}.sc-empty{text-align:center;color:var(--dsw-alias-label-secondary);padding:65px 10px;font-size:14px}
.sc-draft-skills{display:flex;flex-wrap:wrap;gap:7px;padding:10px 0 14px}.sc-draft-skill{display:inline-flex;align-items:center;gap:7px;padding:4px 6px 4px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);font-size:13px}.sc-cancel{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;padding:2px 4px;border-radius:4px}.sc-cancel:hover{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}.sc-cancel:focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}.sc-use:disabled{opacity:.6;cursor:default}.sc-card{border:1px solid var(--dsw-alias-border-l1);border-radius:13px;padding:16px;margin-bottom:10px;background:var(--dsw-alias-bg-base)}.sc-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.sc-name{font-size:17px;font-weight:650;overflow-wrap:anywhere}.sc-origin{margin-top:7px;font-size:12px;color:var(--dsw-alias-label-secondary)}.sc-badge{padding:2px 6px;border-radius:4px;background:var(--dsw-alias-bg-layer-2)}.sc-bundled{color:var(--dsw-alias-brand-primary)}.sc-description{font-size:15px;line-height:1.55;margin:10px 0 8px}.sc-language-note{display:inline-block;margin:12px 0 0;padding:3px 7px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px}.sc-evidence,.sc-original-note{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}.sc-evidence{margin:8px 0;overflow-wrap:anywhere}.sc-original-note{margin:5px 0}.sc-when{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5;margin:0 0 10px}.sc-card-foot{display:flex;align-items:center;justify-content:space-between;padding-top:10px;gap:10px}.sc-use{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);border:0;border-radius:7px;padding:7px 14px;font:inherit;font-size:13px;cursor:pointer}.sc-unavailable{color:var(--dsw-alias-label-secondary);font-size:12px}.sc-select{max-width:160px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border-radius:7px;padding:6px;font:inherit;font-size:12px}.sc-detail{margin-top:14px;padding-top:13px;border-top:1px solid var(--dsw-alias-border-l1);font-size:13px;line-height:1.6}.sc-detail-label{font-weight:650;color:var(--dsw-alias-brand-primary);margin-top:10px}.sc-detail pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:12px;background:var(--dsw-alias-bg-layer-2);padding:12px;border-radius:7px}.sc-footer{padding:12px 25px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
@media(max-width:440px){.sc-header{padding:20px 16px 16px;flex-wrap:wrap}.sc-header-actions{margin-left:auto}.sc-controls{padding:14px 16px}.sc-results{padding:14px 16px 24px}.sc-footer{padding:10px 16px}}
`;
    return { inject: ['slots'], apply(ctx) {
      const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);
      const disposers = [() => { publish(null); style.remove(); },
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({ name: 'conversation.session.header.utilities', id: 'skill-catalog', order: -30, label: 'Skill 列表' }, Trigger)),
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'skill-catalog-drawer' }, Drawer))];
      ctx.effect(() => () => { for (const dispose of disposers.reverse()) dispose(); }, 'skill-catalog resources');
    } };
  }
});
