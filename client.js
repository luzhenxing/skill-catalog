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
    async function requestTagAction(sessionId, action, params, signal, fetcher = fetch) {
      const query = new URLSearchParams({ sessionId, action });
      for (const [key, value] of Object.entries(params || {})) query.set(key, String(value));
      const response = await fetcher('/skill-catalog/api/tags?' + query.toString(), { method: 'POST', credentials: 'same-origin', headers: { 'x-skill-catalog-request': 'tag' }, signal });
      const result = await readJsonResponse(response);
      if (!response.ok) {
        const error = new Error(result.valid && typeof result.value?.error === 'string' && result.value.error ? result.value.error : 'Tag request failed');
        if (result.valid && typeof result.value?.code === 'string') error.code = result.value.code;
        throw error;
      }
      if (!result.valid) throw new Error('Tag response was not valid JSON');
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
    const UPDATE_FILE_CHANGES = ['added', 'removed', 'modified'];
    function validUpdateResult(result) {
      if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
      if (result.status === 'unavailable') return typeof result.reason === 'string' && result.reason.length > 0 && result.reason.length <= 100;
      if (!['current', 'upstream-updated', 'local-modified', 'both-changed'].includes(result.status)) return false;
      if (typeof result.upstreamChanged !== 'boolean' || typeof result.localModified !== 'boolean') return false;
      const upstreamChanged = result.status === 'upstream-updated' || result.status === 'both-changed';
      if (result.upstreamChanged !== upstreamChanged) return false;
      if (result.localModified !== (result.status === 'local-modified' || result.status === 'both-changed')) return false;
      if (upstreamChanged) {
        if (result.files !== null && !(Array.isArray(result.files) && result.files.length <= 500 && result.files.every(file =>
          file && typeof file === 'object' && typeof file.path === 'string' && file.path.length > 0 && file.path.length <= 4096 && UPDATE_FILE_CHANGES.includes(file.change)))) return false;
        if (result.moved !== undefined && result.moved !== null) {
          if (typeof result.moved !== 'object' || Array.isArray(result.moved) || typeof result.moved.from !== 'string' || typeof result.moved.to !== 'string'
            || result.moved.from.length === 0 || result.moved.to.length === 0 || result.moved.from.length > 1024 || result.moved.to.length > 1024) return false;
        }
      }
      return true;
    }
    async function requestUpdateCheck(sessionId, skillIdentity, signal, fetcher = fetch) {
      const query = new URLSearchParams({ sessionId, identity: skillIdentity });
      const response = await fetcher('/skill-catalog/api/update-check?' + query.toString(), { method: 'POST', credentials: 'same-origin', headers: { 'x-skill-catalog-request': 'update-check' }, signal });
      const result = await readJsonResponse(response);
      if (!response.ok) {
        const error = new Error(result.valid && typeof result.value?.error === 'string' && result.value.error ? result.value.error : 'Update check failed');
        if (result.valid && typeof result.value?.code === 'string') error.code = result.value.code;
        throw error;
      }
      if (!result.valid) throw new Error('Update check response was not valid JSON');
      if (!validUpdateResult(result.value)) throw new Error('Invalid update check response');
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
    const TAG_COLORS = ['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'pink', 'slate'];
    const colorLabels = {
      zh: { red: '红色', orange: '橙色', amber: '琥珀色', yellow: '黄色', lime: '青柠色', green: '绿色', emerald: '翡翠绿', teal: '青色', cyan: '青蓝色', sky: '天蓝色', blue: '蓝色', indigo: '靛蓝色', violet: '紫罗兰色', purple: '紫色', pink: '粉色', slate: '灰色' },
      en: { red: 'Red', orange: 'Orange', amber: 'Amber', yellow: 'Yellow', lime: 'Lime', green: 'Green', emerald: 'Emerald', teal: 'Teal', cyan: 'Cyan', sky: 'Sky blue', blue: 'Blue', indigo: 'Indigo', violet: 'Violet', purple: 'Purple', pink: 'Pink', slate: 'Slate' },
    };
    const colorStepKeys = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
    // The tag-card palette is a fixed 8-column grid, so Up/Down move by a full row.
    const tagCardColorStepKeys = { ArrowRight: 1, ArrowDown: 8, ArrowLeft: -1, ArrowUp: -8 };
    const identity = skill => JSON.stringify([skill.provider, skill.source, skill.path ?? skill.resourceBase ?? null, skill.name]);
    const copy = {
      zh: {
        title: 'Skill 列表', subtitle: '当前会话可用 · 用标签整理你的 Skill', close: '关闭 Skill 列表',
        search: '搜索名称、用途或标签', all: '全部', untagged: '未打标签', loading: '正在读取…', refresh: '↻ 刷新',
        incomplete: '列表可能不完整：有提供者未能完成发现，请刷新重试。', emptyMatch: '没有匹配的 Skill', emptyCatalog: '此会话没有找到 Skill',
        explain: '说明', detail: '功能说明', descriptionEmpty: '暂无描述', applicable: '适用：', use: '使用', unavailable: '不可手动调用',
        how: '如何使用', body: 'Skill 原文', bodyEmpty: '暂无正文', detailLoading: '读取说明中…', original: '以下为 Skill 原文，未翻译',
        fallback: '暂无中文翻译 · 显示原文', partial: '部分内容暂无中文翻译 · 保留原文', englishMissing: '暂无英文摘要 · 显示原文',
        evidence: '来源依据：', unknownSource: '未知位置',
        footer: '仅能取消本插件加入且位置可核验的 Skill；手输或编辑过的请在输入框删除。安装来源读取自本机 skills 锁文件并核对目录哈希，只读显示；标签与归属仅保存在本机 DSH 数据目录，不随仓库共享。正文保持原文。',
        inputError: '当前会话的输入框不可用，请切回对话后重试。', duplicate: '该 Skill 已加入当前草稿。', cancel: '取消', cancelled: '已从当前草稿移除所选 Skill。',
        unsafe: '草稿或选中状态已变化，无法安全定位这个 Skill；请在输入框手动编辑。', changed: '草稿正在发送或已变化，请重试；原有内容没有被覆盖。',
        installedFrom: '安装来源：', installedAt: '安装时间：', modifiedAfterInstall: '安装后已修改',
        checkUpdate: '检查更新', recheckUpdate: '重新检查', updateChecking: '检查中…', updateHint: '只读检查：只读取 GitHub 上的目录树和文件差异，不会下载、覆盖或上传本地文件。',
        updateCurrent: '已是最新', updateUpstream: '上游有更新', updateLocal: '仅本地已修改', updateBoth: '两边都有变化', updateUnavailable: '无法检查',
        updateFiles: '上游文件差异', updateFilesMore: '仅显示前 {shown} 项，共 {count} 项变更。', updateMoved: '上游目录已从 {from} 移到 {to}，文件内容未变。', updateLocationMissing: '上游当前未找到原来的安装目录，可能已移动或删除。', updateDiffUnavailable: '已确认上游内容有变化，但未能读取文件差异。', updateNoFileDiff: '未发现文件内容差异，可能仅目录结构或文件权限有变化。', updateLocalNote: '上游未变，本地文件与安装时不同。', updateBothNote: '上游有更新，本地也有修改；此检查不会覆盖任何一边。',
        updateAdded: '新增', updateRemoved: '删除', updateModified: '修改',
        updateReasonNetwork: '网络错误，无法连接 GitHub。', updateReasonTimeout: 'GitHub 响应超时，请稍后重试。', updateReasonRateLimited: 'GitHub 访问次数受限，请稍后再试。', updateReasonHttp: 'GitHub 请求失败（{status}）。', updateReasonInvalid: 'GitHub 返回了无法识别的内容。', updateReasonTruncated: '仓库文件树过大，GitHub 返回的结果不完整。', updateReasonTooLarge: '上游文件树响应过大，无法检查。', updateReasonLocal: '本地安装信息不可核验，无法检查。', updateReasonRequest: '检查请求失败，请稍后重试。',
        completeSummaries: '补完说明', stopSummarizing: '停止', summarizing: '正在调用大模型补全说明…', summaryProgress: '已补全 {completed} 项，正在继续处理剩余 {remaining} 项…', summaryDone: '已补全 {completed} 项说明。', summaryUpToDate: '所有 Skill 都已有说明。', summaryCancelled: '已停止补全，本次完成 {completed} 项，剩余 {remaining} 项。', summaryStopped: '本次补全 {completed} 项，剩余 {remaining} 项未完成，可稍后重试。', summaryFailed: '“{name}”生成失败；本次已补全 {completed} 项，剩余 {remaining} 项，可稍后重试。', summaryError: '补全说明失败，请稍后重试。', summaryNoModel: '当前会话没有可用模型，无法补全说明。', summaryConflicts: '另有 {count} 个同名但原文不同的 Skill；说明 JSON 按名称保存，因此未自动补全。',
        addTag: '＋ 标签', tagPanelFor: '为 {name} 选择标签', tagPanelHint: '勾选后点“保存”才会生效，可多选；新建的标签也会一并保存并贴给当前 Skill。', tagsSaved: '标签已保存', tagCreated: '标签已创建', tagUpdated: '标签已更新', tagDeleted: '标签已删除', tagSaveError: '标签保存失败，请重试。', tagNameInvalid: '标签名称需为 1–12 个字。', tagDuplicate: '已有同名标签。',
        newTagName: '新标签名称', tagColor: '标签颜色', managerNewTag: '新建标签', managerNewTagHint: '新标签只加入标签库，不会自动贴给任何 Skill；可在卡片上按需添加。', createGlobalTag: '新建标签', manageTags: '管理标签', closeManager: '关闭标签管理', closePanel: '关闭标签面板', builtinLocked: '系统标签：自动贴给 DSH 内置 Skill，不能改名或删除', presetLocked: '预置标签：不可删除，可改名或换色', filterGroupLabel: '按标签筛选', showAllTags: '展开全部（{count}）', showAllTagsAria: '展开全部标签，共 {count} 个', collapseTags: '收起标签', tagUsage: '{count} 个 Skill 使用', saveTag: '保存', deleteTag: '删除', deleteTagTitle: '删除标签“{name}”？', deleteTagWarning: '将从 {count} 个 Skill 上移除该标签，此操作不可撤销。', confirmDelete: '确认删除', tagNameLabel: '标签名称',
        editTag: '编辑', editTagColor: '改色', tagFieldName: '名称', tagFieldColor: '颜色', tagSaving: '保存中…', tagDeleting: '删除中…', tagSaved: '已保存', tagUnsaved: '有未保存的修改', tagUnsavedShort: '未保存', tagKeepEditing: '继续编辑', tagDiscard: '放弃修改',
      },
      en: {
        title: 'Skills', subtitle: 'Available in this session · organize your skills with tags', close: 'Close skill list',
        search: 'Search names, purposes or tags', all: 'All', untagged: 'Untagged', loading: 'Loading…', refresh: '↻ Refresh',
        incomplete: 'The list may be incomplete: some providers did not finish discovery. Refresh to retry.', emptyMatch: 'No matching skills', emptyCatalog: 'No skills found for this session',
        explain: 'Details', detail: 'What it does', descriptionEmpty: 'No description', applicable: 'When to use: ', use: 'Use', unavailable: 'Not user-invocable',
        how: 'How to use', body: 'Original skill text', bodyEmpty: 'No content', detailLoading: 'Loading details…', original: 'Original skill text (not translated)',
        fallback: 'No Chinese translation · showing original text', partial: 'Some fields have no Chinese translation · showing original text', englishMissing: 'No English summary · showing original text',
        evidence: 'Source evidence: ', unknownSource: 'Unknown location',
        footer: 'Only skills inserted by this plugin at a verifiable location can be cancelled; edit manually typed or changed tokens in the composer. Install sources come from the local skills lock file and are checked against folder hashes and shown read-only. Tags and assignments stay in local DSH data and are not shared with the repository. Bodies retain their original language.',
        inputError: 'This session’s composer is unavailable. Switch to the conversation and retry.', duplicate: 'This skill is already in the draft.', cancel: 'Cancel', cancelled: 'Removed the selected skill from the current draft.',
        unsafe: 'The draft or selection changed, so this skill cannot be safely located. Edit it in the composer instead.', changed: 'The draft changed or is being sent. Try again; the previous content was not overwritten.',
        installedFrom: 'Installed from: ', installedAt: 'Installed: ', modifiedAfterInstall: 'Modified after install',
        checkUpdate: 'Check for updates', recheckUpdate: 'Check again', updateChecking: 'Checking…', updateHint: 'Read-only: inspects GitHub trees and file differences only. It never downloads, overwrites or uploads local files.',
        updateCurrent: 'Up to date', updateUpstream: 'Update available upstream', updateLocal: 'Local changes only', updateBoth: 'Both sides changed', updateUnavailable: 'Unable to check',
        updateFiles: 'Upstream file differences', updateFilesMore: 'Showing {shown} of {count} changes.', updateMoved: 'The upstream folder moved from {from} to {to}; file contents are unchanged.', updateLocationMissing: 'The originally installed folder was not found upstream; it may have been moved or removed.', updateDiffUnavailable: 'Upstream content changed, but its file differences could not be read.', updateNoFileDiff: 'No content differences found; only folder structure or file modes may have changed.', updateLocalNote: 'Upstream is unchanged; local files differ from the installed version.', updateBothNote: 'Upstream has changed and local files were modified; this check overwrites neither side.',
        updateAdded: 'Added', updateRemoved: 'Removed', updateModified: 'Modified',
        updateReasonNetwork: 'Network error: GitHub could not be reached.', updateReasonTimeout: 'GitHub timed out. Try again later.', updateReasonRateLimited: 'GitHub rate limit reached. Try again later.', updateReasonHttp: 'GitHub request failed ({status}).', updateReasonInvalid: 'GitHub returned an unrecognized response.', updateReasonTruncated: 'The repository tree is too large, so GitHub returned an incomplete result.', updateReasonTooLarge: 'The upstream tree response is too large to inspect.', updateReasonLocal: 'The local installation could not be verified.', updateReasonRequest: 'The update check request failed. Try again later.',
        completeSummaries: 'Complete descriptions', stopSummarizing: 'Stop', summarizing: 'Asking the model for descriptions…', summaryProgress: 'Completed {completed}; continuing with {remaining} remaining…', summaryDone: 'Completed {completed} descriptions.', summaryUpToDate: 'Every skill already has a description.', summaryCancelled: 'Stopped after completing {completed}; {remaining} remain.', summaryStopped: 'Completed {completed}; {remaining} remain. Try again later.', summaryFailed: '“{name}” failed; completed {completed} and {remaining} remain. Try again later.', summaryError: 'Could not complete descriptions. Try again later.', summaryNoModel: 'No model is available for this session.', summaryConflicts: '{count} same-name skill(s) have different source text and were not auto-filled because the JSON is keyed by name.',
        addTag: '＋ Tag', tagPanelFor: 'Choose tags for {name}', tagPanelHint: 'Changes apply only when you click Save. Pick as many as you need; a new tag is saved and attached to this skill at the same time.', tagsSaved: 'Tags saved', tagCreated: 'Tag created', tagUpdated: 'Tag updated', tagDeleted: 'Tag deleted', tagSaveError: 'Could not save tags. Try again.', tagNameInvalid: 'Tag names must be 1–12 characters.', tagDuplicate: 'A tag with this name already exists.',
        newTagName: 'New tag name', tagColor: 'Tag color', managerNewTag: 'New tag', managerNewTagHint: 'New tags are added to the library only. Apply them from a skill card when needed.', createGlobalTag: 'Create tag', manageTags: 'Manage tags', closeManager: 'Close tag manager', closePanel: 'Close tag panel', builtinLocked: 'System tag: automatic for DSH built-in skills; it cannot be renamed or deleted', presetLocked: 'Preset tag: cannot be deleted; you can rename or recolor it', filterGroupLabel: 'Filter by tag', showAllTags: 'Show all ({count})', showAllTagsAria: 'Show all {count} tags', collapseTags: 'Collapse tags', tagUsage: '{count} skill(s) using it', saveTag: 'Save', deleteTag: 'Delete', deleteTagTitle: 'Delete tag “{name}”?', deleteTagWarning: 'It will be removed from {count} skill(s). This cannot be undone.', confirmDelete: 'Delete tag', tagNameLabel: 'Tag name',
        editTag: 'Edit', editTagColor: 'Recolor', tagFieldName: 'Name', tagFieldColor: 'Color', tagSaving: 'Saving…', tagDeleting: 'Deleting…', tagSaved: 'Saved', tagUnsaved: 'Unsaved changes', tagUnsavedShort: 'Unsaved', tagKeepEditing: 'Keep editing', tagDiscard: 'Discard',
      },
    };
    const safeTagName = value => {
      if (typeof value !== 'string') return '';
      const name = value.trim();
      const length = Array.from(name).length;
      return length >= 1 && length <= 12 && !/[\u0000-\u001f\u007f]/.test(name) ? name : '';
    };
    const validTagCatalog = data => !!data && Array.isArray(data.skills) && Array.isArray(data.tags);
    const PRESET_TAG_IDS = new Set(['self', 'third-party']);
    const isProtectedTag = tag => !!tag && (tag.builtin === true || PRESET_TAG_IDS.has(tag.id));
    const isTagCardDirty = (tag, edit) => {
      if (!tag) return false;
      const current = edit || { name: tag.name, color: tag.color };
      return tag.builtin === true ? current.color !== tag.color : current.name !== tag.name || current.color !== tag.color;
    };
    // 自建、第三方、内置始终占据筛选栏前三个标签位，其余标签再按使用次数排序。
    const PINNED_FILTER_TAG_IDS = ['self', 'third-party', 'builtin'];
    const tagUsageCount = tag => Number.isSafeInteger(tag?.usageCount) && tag.usageCount > 0 ? tag.usageCount : 0;
    const filterTagLabel = tag => `${tag?.name ?? ''} (${tagUsageCount(tag)})`;
    const sortTagsByUsage = tags => (Array.isArray(tags) ? tags : []).map((tag, index) => {
      const rank = PINNED_FILTER_TAG_IDS.indexOf(tag?.id);
      return {
        tag,
        index,
        rank: rank === -1 ? PINNED_FILTER_TAG_IDS.length : rank,
        usage: tagUsageCount(tag),
      };
    }).sort((a, b) => a.rank - b.rank || b.usage - a.usage || a.index - b.index).map(item => item.tag);
    const wrappedRowCount = (widths, maxWidth, gap) => {
      let rows = 0;
      let used = 0;
      for (const width of widths) {
        if (!(width > 0)) continue;
        if (rows === 0) { rows = 1; used = width; continue; }
        if (used > 0 && used + gap + width > maxWidth + 0.5) { rows++; used = width; }
        else used = used > 0 ? used + gap + width : width;
      }
      return rows;
    };
    const fitFilterTags = ({ leadingWidths = [], tagWidths = [], trailingWidths = [], toggleWidth = 0, maxWidth, gap = 6, maxRows = 2 }) => {
      if (!(maxWidth > 0) || !tagWidths.length) return { overflow: false, visibleCount: tagWidths.length };
      if (wrappedRowCount([...leadingWidths, ...tagWidths, ...trailingWidths], maxWidth, gap) <= maxRows) return { overflow: false, visibleCount: tagWidths.length };
      for (let visible = tagWidths.length - 1; visible >= 0; visible--) {
        const rows = wrappedRowCount([...leadingWidths, ...tagWidths.slice(0, visible), toggleWidth, ...trailingWidths], maxWidth, gap);
        if (rows <= maxRows) return { overflow: true, visibleCount: visible };
      }
      return { overflow: true, visibleCount: 0 };
    };
    const tagsForSkill = (skill, tags) => {
      const ids = Array.isArray(skill?.tagIds) ? skill.tagIds : [];
      return (Array.isArray(tags) ? tags : []).filter(tag => ids.includes(tag.id));
    };
    const sameTagIds = (left, right) => {
      const a = new Set(Array.isArray(left) ? left : []);
      const b = new Set(Array.isArray(right) ? right : []);
      return a.size === b.size && [...a].every(id => b.has(id));
    };
    // The skill tag panel edits a local draft. Saving applies the checkbox
    // selection and, when a name was typed, creates the new tag attached to
    // the same skill. Built-in tags are never part of the submitted list.
    const planTagSave = ({ savedIds, draftIds, tags, rawName }) => {
      const list = Array.isArray(tags) ? tags : [];
      const known = list.filter(tag => !tag.builtin).map(tag => tag.id);
      const draft = new Set(Array.isArray(draftIds) ? draftIds : []);
      const saved = new Set(Array.isArray(savedIds) ? savedIds : []);
      const ids = known.filter(id => draft.has(id));
      const baseline = known.filter(id => saved.has(id));
      const raw = typeof rawName === 'string' ? rawName : '';
      const name = safeTagName(raw);
      const selectionChanged = !sameTagIds(ids, baseline);
      if (raw.trim() && !name) return { ok: false, error: 'invalid-name', name: '', ids, selectionChanged, changed: false };
      if (name && list.some(tag => tag.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: 'duplicate-name', name: '', ids, selectionChanged, changed: false };
      return { ok: true, error: '', name, ids, selectionChanged, changed: selectionChanged || !!name };
    };
    const matchesTagFilter = (skill, filter, tags) => {
      const ids = Array.isArray(skill?.tagIds) ? skill.tagIds : [];
      const available = Array.isArray(tags) ? tags : [];
      if (filter === 'all') return true;
      if (filter === 'untagged') return !ids.some(id => available.some(tag => tag.id === id));
      return available.some(tag => tag.id === filter) && ids.includes(filter);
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
    // Local search: no embeddings and no network. Ranking prefers exact names
    // and user tags, while still matching descriptions, invocation guidance and
    // install labels. A phrase combines the whole-phrase score with component
    // scores when every strong component matches (with a guarded bigram
    // fallback for long unsegmented Chinese queries).
    const searchSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
      : null;
    const SEARCH_STOP_WORDS = new Set([
      '请', '帮', '我', '你', '找', '找一找', '找找', '写', '做', '用', '查', '查看', '生成', '做一个', '做一份', '帮我',
      '一个', '一份', '如何', '怎么', '怎样', '什么', '哪些', '是否', '需要', '想要', '的', '了', '和', '与', '或', '把', '给', '来', '在', '到',
      '整理', '处理', '管理', '获取', '了解', '学会', '一下', '这个', '那个', '可以', '能', '我想', '我要',
    ]);
    const SEARCH_CLAUSE_SPLIT = /[，,。;；!！?？\n]|\.(?=\s|$)/;
    const SEARCH_NEGATED_CLAUSE = /(?:不负责|不适用于|不适用|不用于|不处理|不支持|不包括|不包含|不涉及|不提供|不在本|不在该|无法|not for\b|not intended for\b|not designed for\b|not meant for\b|does not (?:cover|support|handle|include)\b|doesn['’]t (?:cover|support|handle|include)\b)/i;
    const SEARCH_ALIASES = {
      '表格': ['sheets'], '电子表格': ['sheets'], '演示文稿': ['slides'], '幻灯片': ['slides'], 'ppt': ['slides'],
      '审批': ['approval'], '日历': ['calendar'], '日程': ['calendar'], '邮件': ['mail'], '邮箱': ['mail'], '考勤': ['attendance'],
      '文档': ['doc'], '知识库': ['wiki'], '知识空间': ['wiki'], '画板': ['whiteboard'], '白板': ['whiteboard'],
      '图片': ['image'], '生图': ['image'], '搜索': ['search'], '网页': ['web'], '会议': ['meeting'], '纪要': ['summary'],
      '任务': ['task'], '联系人': ['contact'], '性能': ['performance'], '组件': ['components'], '拷问': ['追问'], '周报': ['standup'],
      '检查': ['审查', 'review', 'audit', 'check'], '云盘': ['drive'], '云文档': ['doc'],
    };
    const normalizeSearchText = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase();
    const searchVariantsFor = token => [token, ...(SEARCH_ALIASES[token] || [])];
    const positiveSearchIncludes = (text, token) => {
      if (!text.includes(token)) return false;
      const hits = text.split(SEARCH_CLAUSE_SPLIT).filter(clause => clause.includes(token));
      return hits.some(clause => !SEARCH_NEGATED_CLAUSE.test(clause));
    };
    const cleanupSearchPhrase = phrase => {
      let rest = phrase;
      const polite = rest.match(/^(?:请|麻烦)?(?:帮我|帮忙|给我|我想|我要|想|要)(.*)$/u);
      if (polite) rest = polite[1];
      const verb = rest.match(/^(?:找一找|找找|查找|搜索|找|写|做|查|查看|用|生成|整理|处理|了解|学习|学|来)(?:一下|一个|一份|个|份)?(.*)$/u);
      if (verb) rest = verb[1];
      return rest.trim() || phrase;
    };
    const rawSearchTokens = phrase => {
      const pieces = [];
      let hanRun = '';
      const flush = () => { if (hanRun) { pieces.push(hanRun); hanRun = ''; } };
      const parts = searchSegmenter
        ? [...searchSegmenter.segment(phrase)]
        : (String(phrase).match(/[\p{Script=Han}]+|[a-z0-9]+/gu) || []).map(segment => ({ segment, isWordLike: true }));
      for (const part of parts) {
        if (!part.isWordLike) { flush(); continue; }
        const word = normalizeSearchText(part.segment);
        if (!word) continue;
        if (/^[\p{Script=Han}]$/u.test(word)) { hanRun += word; continue; }
        flush();
        if (word.length >= 2 || /[a-z0-9]/.test(word)) pieces.push(word);
      }
      flush();
      const kept = [];
      for (const piece of pieces) {
        if (SEARCH_STOP_WORDS.has(piece)) continue;
        if (!kept.includes(piece)) kept.push(piece);
      }
      return kept.length ? kept : [phrase];
    };
    const searchTokensFor = phrase => {
      const tokens = rawSearchTokens(cleanupSearchPhrase(phrase));
      if (tokens.length === 1 && /^[\p{Script=Han}]{3,}$/u.test(tokens[0])) {
        const chars = [...tokens[0]];
        const chunks = [];
        for (let i = 0; i < chars.length; i += 2) chunks.push(chars.slice(i, i + 2).join(''));
        return { tokens: chunks, fuzzy: true };
      }
      return { tokens, fuzzy: false };
    };
    const searchFieldsForSkill = (skill, tags, language) => {
      const localized = summary(skill, language);
      const fields = [];
      const add = (kind, text, weight) => {
        const normalized = normalizeSearchText(text);
        if (normalized) fields.push({ kind, text: normalized, weight });
      };
      add('name', skill?.name, 0);
      for (const tag of tagsForSkill(skill, tags)) add('tag', tag.name, 70);
      add('brief', localized.brief, 46);
      add('description', skill?.description, 24);
      add('localizedDescription', localized.description, 20);
      add('whenToUse', skill?.whenToUse, 10);
      add('localizedWhenToUse', localized.whenToUse, 10);
      add('source', skill?.source, 3);
      add('installLabel', skill?.provenance?.install?.label, 3);
      return fields;
    };
    const scoreSearchField = (field, token) => {
      let best = 0;
      searchVariantsFor(token).forEach((variant, index) => {
        let score = 0;
        if (field.text === variant) score = field.kind === 'tag' ? field.weight * 1.5 : field.weight;
        else if (variant.length && (field.kind === 'name' || field.kind === 'tag' ? field.text.includes(variant) : positiveSearchIncludes(field.text, variant))) {
          score = field.kind === 'tag' ? field.weight * 0.6 : field.weight;
        }
        if (index > 0) score *= 0.6;
        if (score > best) best = score;
      });
      return best;
    };
    const scoreSearchToken = (fields, token) => {
      let score = 0;
      for (const field of fields) {
        if (field.kind === 'name') {
          let best = 0;
          searchVariantsFor(token).forEach((variant, index) => {
            let value = 0;
            if (field.text === variant) value = 260;
            else if (field.text.split(/[-_./\s]+/).includes(variant)) value = 150;
            else if (field.text.startsWith(variant)) value = 140;
            else if (field.text.includes(variant)) value = 85;
            if (index > 0) value *= 0.6;
            if (value > best) best = value;
          });
          score += best;
        } else score += scoreSearchField(field, token);
      }
      return score;
    };
    const rankSkills = (skills, query, options = {}) => {
      const list = Array.isArray(skills) ? skills : [];
      const tags = Array.isArray(options.tags) ? options.tags : [];
      const language = options.language === 'en' ? 'en' : 'zh';
      const filter = typeof options.filter === 'string' ? options.filter : 'all';
      const candidates = [];
      list.forEach((skill, index) => {
        if (matchesTagFilter(skill, filter, tags)) candidates.push({ skill, index });
      });
      const normalized = normalizeSearchText(query).trim();
      if (!normalized) return candidates.map(item => item.skill);
      const rawPhrases = normalized.split(/\s+/).filter(Boolean).slice(0, 12);
      const phrases = rawPhrases.map(cleanupSearchPhrase).map(value => value.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 12);
      const info = (phrases.length ? phrases : rawPhrases).map(phrase => ({ phrase, ...searchTokensFor(phrase) }));
      const rows = [];
      for (const { skill, index } of candidates) {
        const fields = searchFieldsForSkill(skill, tags, language);
        let total = 0;
        let matched = true;
        for (const { phrase, tokens, fuzzy } of info) {
          const exact = scoreSearchToken(fields, phrase);
          let tokenScore = 0;
          let hits = 0;
          let strong = 0;
          let strongHits = 0;
          for (const token of tokens) {
            const score = scoreSearchToken(fields, token);
            if (score) hits++;
            if (!/^[\p{Script=Han}]$/u.test(token)) { strong++; if (score) strongHits++; }
            tokenScore += score;
          }
          const single = tokens.length === 1 && tokens[0] === phrase;
          const strongAll = strong ? strongHits === strong : hits === tokens.length;
          const coverage = strong ? strongHits / strong : hits / tokens.length;
          const partialOk = fuzzy && strong >= 2 && strongHits >= 2 && coverage >= 0.6;
          const phraseScore = single ? exact : exact + (strongAll ? tokenScore * 0.8 : partialOk ? tokenScore * 0.8 * coverage : 0);
          if (!phraseScore) { matched = false; break; }
          total += phraseScore;
        }
        if (matched && total > 0) rows.push({ skill, score: Math.round(total * 10) / 10, index });
      }
      rows.sort((a, b) => b.score - a.score || a.index - b.index);
      return rows.map(row => row.skill);
    };
    if (typeof require.__skillCatalogTest === 'function') require.__skillCatalogTest(createDraftSkillController, { requestTagAction, requestSummaryBatch, requestUpdateCheck, validUpdateResult, createSummaryController, readJsonResponse, getJson, safeInstallUrl, safeTagName, tagsForSkill, matchesTagFilter, isProtectedTag, isTagCardDirty, sortTagsByUsage, filterTagLabel, wrappedRowCount, fitFilterTags, sameTagIds, planTagSave, TAG_COLORS, normalizeSearchText, cleanupSearchPhrase, searchTokensFor, searchFieldsForSkill, scoreSearchToken, positiveSearchIncludes, rankSkills });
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
    function FilterBar({ tags, activeFilter, disabled, language, t, onChoose, onManage }) {
      const sortedTags = sortTagsByUsage(tags);
      const [expanded, setExpanded] = React.useState(false);
      const [fit, setFit] = React.useState({ overflow: false, visibleCount: sortedTags.length });
      const barRef = React.useRef(null);
      const probeRef = React.useRef(null);
      const signature = language + '|' + sortedTags.map(tag => [tag.id, tag.name, tag.usageCount, tag.color].join(':')).join('|') + '|' + t.all + '|' + t.untagged + '|' + t.manageTags + '|' + t.showAllTags;
      React.useLayoutEffect(() => {
        const bar = barRef.current;
        const probe = probeRef.current;
        if (!bar || !probe) return;
        function measure() {
          const maxWidth = bar.clientWidth;
          if (!maxWidth) return;
          const widths = [...probe.querySelectorAll('button')].map(button => button.getBoundingClientRect().width);
          const tagWidths = widths.slice(2, 2 + sortedTags.length);
          const toggleWidth = widths[2 + sortedTags.length];
          const manageWidth = widths[3 + sortedTags.length];
          const gap = parseFloat(getComputedStyle(bar).columnGap || '') || 6;
          const next = fitFilterTags({ leadingWidths: widths.slice(0, 2), tagWidths, trailingWidths: [manageWidth], toggleWidth, maxWidth, gap, maxRows: 2 });
          setFit(prev => prev.overflow === next.overflow && prev.visibleCount === next.visibleCount ? prev : next);
        }
        measure();
        if (typeof ResizeObserver === 'function') {
          const observer = new ResizeObserver(measure);
          observer.observe(bar);
          return () => observer.disconnect();
        }
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
      }, [signature]);
      const activeTagHidden = fit.overflow && activeFilter !== 'all' && activeFilter !== 'untagged'
        && !sortedTags.slice(0, fit.visibleCount).some(tag => tag.id === activeFilter);
      const showingAll = expanded || activeTagHidden || !fit.overflow;
      const visibleTags = showingAll ? sortedTags : sortedTags.slice(0, fit.visibleCount);
      const showToggle = fit.overflow && !activeTagHidden;
      const showAllLabel = t.showAllTags.replace('{count}', String(sortedTags.length));
      const filterButton = (label, click, className = 'sc-filter', extra = {}) => h('button', { type: 'button', className, onClick: click, ...extra }, label);
      return h('div', { className: 'sc-filter-row' },
        h('div', { className: 'sc-filters', ref: barRef, role: 'group', 'aria-label': t.filterGroupLabel },
          filterButton(t.all, () => onChoose('all'), 'sc-filter' + (activeFilter === 'all' ? ' sc-selected' : ''), { 'aria-pressed': activeFilter === 'all' }),
          filterButton(t.untagged, () => onChoose('untagged'), 'sc-filter' + (activeFilter === 'untagged' ? ' sc-selected' : ''), { 'aria-pressed': activeFilter === 'untagged' }),
          visibleTags.map(tag => filterButton(filterTagLabel(tag), () => onChoose(tag.id), 'sc-filter sc-filter-tag sc-tag-' + tag.color + (activeFilter === tag.id ? ' sc-selected' : ''), { key: tag.id, 'aria-pressed': activeFilter === tag.id })),
          showToggle && filterButton(expanded ? t.collapseTags : showAllLabel, () => setExpanded(value => !value), 'sc-filter sc-filter-toggle', { 'aria-expanded': expanded, title: t.showAllTagsAria.replace('{count}', String(sortedTags.length)) }),
          filterButton(t.manageTags, onManage, 'sc-filter sc-manage-tags', { disabled, 'aria-haspopup': 'dialog' })),
        h('div', { className: 'sc-filters sc-filters-measure', ref: probeRef, 'aria-hidden': true },
          h('button', { type: 'button', className: 'sc-filter', tabIndex: -1 }, t.all),
          h('button', { type: 'button', className: 'sc-filter', tabIndex: -1 }, t.untagged),
          sortedTags.map(tag => h('button', { type: 'button', className: 'sc-filter sc-filter-tag sc-tag-' + tag.color, tabIndex: -1, key: 'probe-' + tag.id }, filterTagLabel(tag))),
          h('button', { type: 'button', className: 'sc-filter sc-filter-toggle', tabIndex: -1 }, showAllLabel),
          h('button', { type: 'button', className: 'sc-filter sc-manage-tags', tabIndex: -1 }, t.manageTags)));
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
      const [tagBusy, setTagBusy] = React.useState(false);
      const [tagEditor, setTagEditor] = React.useState(null);
      const [tagDraft, setTagDraft] = React.useState(null);
      const [tagManager, setTagManager] = React.useState(false);
      const [newTag, setNewTag] = React.useState({ name: '', color: TAG_COLORS[0] });
      const [managerNewTag, setManagerNewTag] = React.useState({ name: '', color: TAG_COLORS[0] });
      const [tagCardOpen, setTagCardOpen] = React.useState({});
      const [tagCardEdits, setTagCardEdits] = React.useState({});
      const [tagCardFeedback, setTagCardFeedback] = React.useState({});
      const [tagCardDeleteId, setTagCardDeleteId] = React.useState(null);
      const [tagCardDiscardId, setTagCardDiscardId] = React.useState(null);
      const [tagCardBusy, setTagCardBusy] = React.useState({ id: null, kind: '' });
      const [managerCloseTarget, setManagerCloseTarget] = React.useState('');
      const [tagFeedback, setTagFeedback] = React.useState(null);
      const [revision, refresh] = React.useReducer(n => n + 1, 0);
      const [summaryState, setSummaryState] = React.useState(null);
      const [updateChecks, setUpdateChecks] = React.useState({});
      const tagInFlight = React.useRef(false);
      const managerColorRefs = React.useRef([]);
      const managerInputRef = React.useRef(null);
      const tagCardNoticeTimers = React.useRef({});
      const tagCardNameRefs = React.useRef({});
      const tagCardSwatchRefs = React.useRef({});
      const tagCardEditRefs = React.useRef({});
      const tagCardSaveRefs = React.useRef({});
      const tagCardDeleteRefs = React.useRef({});
      const tagCardCancelDeleteRefs = React.useRef({});
      const tagCardConfirmDeleteRefs = React.useRef({});
      const tagCardConfirmBoxRefs = React.useRef({});
      const tagCardKeepRefs = React.useRef({});
      const tagCardDiscardRefs = React.useRef({});
      const summaryController = React.useRef(null);
      if (!summaryController.current) summaryController.current = createSummaryController();
      const summaryAbort = React.useRef(null);
      const requestController = React.useRef(null);
      const detailController = React.useRef(null);
      const detailRequestSeq = React.useRef(new Map());
      const updateControllers = React.useRef(new Map());
      const dialogRef = React.useRef(null);
      const tagUiRef = React.useRef({});
      tagUiRef.current = { editor: tagEditor, manager: tagManager, escape: handleTagEscape };
      React.useEffect(() => {
        if (!activeSession) { setSummaryState(null); return; }
        const sessionId = activeSession.sessionId;
        const controller = new AbortController();
        tagInFlight.current = false; setTagBusy(false); setTagEditor(null); setTagDraft(null); setTagManager(false);
        setNewTag({ name: '', color: TAG_COLORS[0] }); setManagerNewTag({ name: '', color: TAG_COLORS[0] }); clearTagCardState();
        setTagFeedback(null);
        summaryController.current.cancel(); summaryAbort.current?.abort(); summaryAbort.current = null; setSummaryState(null);
        updateControllers.current.forEach(controller => controller.abort()); updateControllers.current.clear(); setUpdateChecks({});
        requestController.current = controller;
        detailController.current?.abort();
        detailController.current = new AbortController();
        detailRequestSeq.current.clear();
        setLoading(true); setCatalog(null); setDetail({ sessionId, revision, items: {} }); setError(''); setNotice(''); setSearch('');
        getJson(sessionId, null, controller.signal).then(data => {
          if (!controller.signal.aborted && view()?.sessionId === sessionId) setCatalog({ sessionId, revision, ...data });
        }).catch(e => { if (!controller.signal.aborted && view()?.sessionId === sessionId) setError(e.message); }).finally(() => { if (!controller.signal.aborted && view()?.sessionId === sessionId) setLoading(false); });
        return () => { controller.abort(); detailController.current?.abort(); updateControllers.current.forEach(item => item.abort()); updateControllers.current.clear(); tagInFlight.current = false; clearTagCardNoticeTimers(); summaryController.current.cancel(); summaryAbort.current?.abort(); if (requestController.current === controller) requestController.current = null; };
      }, [activeSession?.sessionId, revision]);
      React.useEffect(() => {
        if (!activeSession) return;
        const previousFocus = document.activeElement;
        const dialog = dialogRef.current;
        dialog?.querySelector('.sc-close')?.focus();
        const key = event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            const ui = tagUiRef.current || {};
            if (typeof ui.escape === 'function') ui.escape();
            return;
          }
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
        if (!catalog || catalog.sessionId !== sessionId || catalog.revision !== revision || loading || !catalog.complete || !Number.isSafeInteger(pending) || pending <= 0 || summaryController.current.pending() || tagInFlight.current || view()?.sessionId !== sessionId) return;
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
      function closeTagEditor() {
        setTagEditor(null);
        setTagDraft(null);
        setNewTag({ name: '', color: TAG_COLORS[0] });
        setTagFeedback(null);
      }
      function clearTagCardNoticeTimer(tagId) {
        const timer = tagCardNoticeTimers.current[tagId];
        if (timer) { clearTimeout(timer); delete tagCardNoticeTimers.current[tagId]; }
      }
      function clearTagCardNoticeTimers() {
        for (const timer of Object.values(tagCardNoticeTimers.current)) clearTimeout(timer);
        tagCardNoticeTimers.current = {};
      }
      function clearTagCardState() {
        clearTagCardNoticeTimers();
        setTagCardOpen({});
        setTagCardEdits({});
        setTagCardFeedback({});
        setTagCardDeleteId(null);
        setTagCardDiscardId(null);
        setTagCardBusy({ id: null, kind: '' });
        setManagerCloseTarget('');
      }
      function setTagCardFeedbackFor(tagId, value) {
        setTagCardFeedback(prev => {
          const next = { ...prev };
          if (value === null) delete next[tagId]; else next[tagId] = value;
          return next;
        });
      }
      function closeTagManager() {
        setTagManager(false);
        clearTagCardState();
        setTagFeedback(null);
      }
      function toggleTagEditor(skill) {
        const key = identity(skill);
        if (tagEditor === key) closeTagEditor();
        else { setTagEditor(key); setTagDraft(null); setNewTag({ name: '', color: TAG_COLORS[0] }); setTagFeedback(null); }
      }
      function openTagManager() {
        clearTagCardState();
        setManagerNewTag({ name: '', color: TAG_COLORS[0] });
        setTagEditor(null);
        setTagDraft(null);
        setNewTag({ name: '', color: TAG_COLORS[0] });
        setTagFeedback(null);
        setTagManager(true);
      }
      async function requestTagMutation(action, params) {
        const sessionId = activeSession.sessionId;
        if (tagInFlight.current) return { error: { code: 'busy' } };
        if (!catalog || catalog.sessionId !== sessionId || catalog.revision !== revision || view()?.sessionId !== sessionId) return { error: { code: 'stale' } };
        const controller = requestController.current;
        if (!controller || controller.signal.aborted) return { error: { code: 'stale' } };
        tagInFlight.current = true;
        setTagBusy(true);
        setTagFeedback(null);
        try {
          const data = await requestTagAction(sessionId, action, params, controller.signal);
          if (controller.signal.aborted || view()?.sessionId !== sessionId) return { error: { code: 'stale' } };
          if (!validTagCatalog(data)) throw new Error('Invalid tag response');
          setCatalog({ sessionId, revision, ...data });
          return { data };
        } catch (e) {
          if (!controller.signal.aborted && view()?.sessionId === sessionId) return { error: { code: e?.code || 'network', message: e?.message || '' } };
          return { error: { code: 'stale' } };
        } finally {
          if (!controller.signal.aborted) {
            tagInFlight.current = false;
            if (view()?.sessionId === sessionId) setTagBusy(false);
          }
        }
      }
      async function sendTagMutation(action, params, successMessage, duplicateMessage = t.tagSaveError) {
        const result = await requestTagMutation(action, params);
        if (result.error) {
          if (result.error.code !== 'busy' && result.error.code !== 'stale') {
            setTagFeedback({ kind: 'error', text: result.error.code === 'duplicate-name' ? duplicateMessage : t.tagSaveError });
          }
          return null;
        }
        setTagFeedback({ kind: 'notice', text: successMessage });
        return result.data;
      }
      function toggleSkillTag(skill, tag) {
        if (!tag || tag.builtin || tagBusy || tagInFlight.current) return;
        const key = identity(skill);
        setTagDraft(prev => {
          const current = prev && prev.key === key ? prev.selected : tagsForSkill(skill, currentTags).filter(item => !item.builtin).map(item => item.id);
          return { key, selected: current.includes(tag.id) ? current.filter(id => id !== tag.id) : [...current, tag.id] };
        });
        setTagFeedback(null);
      }
      async function saveSkillTags(skill) {
        if (!skill || tagBusy || tagInFlight.current) return;
        const key = identity(skill);
        if (tagEditor !== key || !catalog) return;
        const savedIds = tagsForSkill(skill, currentTags).filter(item => !item.builtin).map(item => item.id);
        const draftIds = tagDraft && tagDraft.key === key ? tagDraft.selected : savedIds;
        const plan = planTagSave({ savedIds, draftIds, tags: currentTags, rawName: newTag.name });
        if (!plan.ok) {
          setTagFeedback({ kind: 'error', text: plan.error === 'invalid-name' ? t.tagNameInvalid : t.tagDuplicate });
          return;
        }
        if (!plan.changed) return;
        setTagFeedback(null);
        let createdId = null;
        if (plan.name) {
          const knownIds = new Set(currentTags.map(tag => tag.id));
          const color = TAG_COLORS.includes(newTag.color) ? newTag.color : TAG_COLORS[0];
          const created = await requestTagMutation('create', { identity: key, name: plan.name, color });
          if (created.error) {
            setTagFeedback({ kind: 'error', text: created.error.code === 'duplicate-name' ? t.tagDuplicate : t.tagSaveError });
            return;
          }
          const fresh = created.data.tags.find(tag => !knownIds.has(tag.id));
          if (!fresh) { setTagFeedback({ kind: 'error', text: t.tagSaveError }); return; }
          createdId = fresh.id;
          setNewTag({ name: '', color: TAG_COLORS[0] });
          // The server attaches the new tag right away. Keep the remaining
          // checkbox edits as a draft so a failed second step can be retried.
          setTagDraft({ key, selected: [...plan.ids, createdId] });
        }
        if (!createdId || plan.selectionChanged) {
          const desired = createdId ? [...plan.ids, createdId] : plan.ids;
          const assigned = await requestTagMutation('assign', { identity: key, tags: desired.join(',') });
          if (assigned.error) {
            setTagFeedback({ kind: 'error', text: t.tagSaveError });
            return;
          }
        }
        setTagDraft(null);
        setTagFeedback({ kind: 'notice', text: t.tagsSaved });
      }
      async function createManagedTag() {
        const name = safeTagName(managerNewTag.name);
        if (!name) { setTagFeedback({ kind: 'error', text: t.tagNameInvalid }); return; }
        if (tagBusy || tagInFlight.current) return;
        if (currentTags.some(tag => tag.name.toLowerCase() === name.toLowerCase())) { setTagFeedback({ kind: 'error', text: t.tagDuplicate }); return; }
        const data = await sendTagMutation('create', { name, color: TAG_COLORS.includes(managerNewTag.color) ? managerNewTag.color : TAG_COLORS[0] }, t.tagCreated, t.tagDuplicate);
        if (data) {
          setManagerNewTag({ name: '', color: TAG_COLORS[0] });
          setTimeout(() => managerInputRef.current?.focus(), 0);
        }
      }
      function focusTagCardAfter(tagId, delay = 40) {
        setTimeout(() => {
          const el = tagCardNameRefs.current[tagId] || tagCardEditRefs.current[tagId];
          if (el) el.focus();
        }, delay);
      }
      function focusTagCardSwatch(tagId, color) {
        setTimeout(() => tagCardSwatchRefs.current[tagId + ':' + color]?.focus(), 0);
      }
      function openTagCard(tag) {
        if (tagBusy || tagInFlight.current) return;
        clearTagCardNoticeTimer(tag.id);
        setTagCardOpen(prev => ({ ...prev, [tag.id]: true }));
        setTagCardEdits(prev => prev[tag.id] ? prev : ({ ...prev, [tag.id]: { name: tag.name, color: tag.color } }));
        setTagCardDeleteId(null);
        setTagCardDiscardId(null);
        setManagerCloseTarget('');
        setTagCardFeedbackFor(tag.id, null);
        focusTagCardAfter(tag.id);
      }
      function editTagCardDraft(tag, change) {
        setTagCardEdits(prev => {
          const current = prev[tag.id] || { name: tag.name, color: tag.color };
          return { ...prev, [tag.id]: { ...current, ...change } };
        });
        setTagCardFeedback(prev => {
          if (!prev[tag.id]) return prev;
          const next = { ...prev };
          delete next[tag.id];
          return next;
        });
        setTagCardDiscardId(null);
        setManagerCloseTarget('');
      }
      function closeTagCard(tag) {
        clearTagCardNoticeTimer(tag.id);
        setTagCardOpen(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
        setTagCardEdits(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
        setTagCardDeleteId(null);
        setTagCardDiscardId(null);
        setManagerCloseTarget('');
        setTagCardFeedbackFor(tag.id, null);
        setTimeout(() => tagCardEditRefs.current[tag.id]?.focus(), 40);
      }
      function findDirtyTagCard(open = tagCardOpen, edits = tagCardEdits) {
        return currentTags.find(tag => open[tag.id] && edits[tag.id] && isTagCardDirty(tag, edits[tag.id]));
      }
      function showManagerCloseGuard(target, dirtyTag) {
        if (!dirtyTag) {
          if (target === 'drawer') { publish(null); return; }
          closeTagManager();
          setTimeout(() => dialogRef.current?.querySelector('.sc-manage-tags')?.focus(), 50);
          return;
        }
        setManagerCloseTarget(target);
        setTagCardDeleteId(null);
        setTagCardDiscardId(dirtyTag.id);
        setTimeout(() => {
          const keep = tagCardKeepRefs.current[dirtyTag.id];
          if (keep?.scrollIntoView) keep.scrollIntoView({ block: 'nearest' });
          keep?.focus();
        }, 60);
      }
      function requestCloseTagManager() {
        if (tagInFlight.current) return;
        if (tagCardDiscardId) { tagCardKeepRefs.current[tagCardDiscardId]?.focus(); return; }
        showManagerCloseGuard('manager', findDirtyTagCard());
      }
      function requestCloseDrawer() {
        if (tagInFlight.current) return;
        if (tagManager) {
          if (tagCardDiscardId) { tagCardKeepRefs.current[tagCardDiscardId]?.focus(); return; }
          const dirtyTag = findDirtyTagCard();
          if (dirtyTag) { showManagerCloseGuard('drawer', dirtyTag); return; }
        }
        publish(null);
      }
      function requestCancelTagCard(tag) {
        if (!tag || tagBusy || tagInFlight.current) return;
        if (isTagCardDirty(tag, tagCardEdits[tag.id])) {
          setTagCardDeleteId(null);
          setManagerCloseTarget('');
          setTagCardDiscardId(tag.id);
          setTimeout(() => tagCardKeepRefs.current[tag.id]?.focus(), 40);
        } else closeTagCard(tag);
      }
      function keepEditingTagCard(tag) {
        if (!tag || tagBusy || tagInFlight.current) return;
        setTagCardDiscardId(null);
        setManagerCloseTarget('');
        setTimeout(() => {
          const edit = tagCardEdits[tag.id];
          const color = edit?.color || tag.color;
          const el = tag.builtin === true ? tagCardSwatchRefs.current[tag.id + ':' + color] : tagCardNameRefs.current[tag.id];
          (el || tagCardNameRefs.current[tag.id] || tagCardEditRefs.current[tag.id])?.focus();
        }, 40);
      }
      function discardTagCardChanges(tag) {
        if (!tag || tagBusy || tagInFlight.current) return;
        const target = managerCloseTarget;
        if (target === 'drawer') {
          clearTagCardState();
          publish(null);
          return;
        }
        if (target === 'manager') { closeTagManager(); setTimeout(() => dialogRef.current?.querySelector('.sc-manage-tags')?.focus(), 50); return; }
        closeTagCard(tag);
      }
      function handleTagEscape() {
        if (tagInFlight.current) return;
        if (tagManager) {
          if (tagCardDeleteId) {
            const id = tagCardDeleteId;
            setTagCardDeleteId(null);
            setTimeout(() => tagCardDeleteRefs.current[id]?.focus(), 30);
            return;
          }
          if (tagCardDiscardId) {
            const tag = currentTags.find(item => item.id === tagCardDiscardId);
            if (tag) keepEditingTagCard(tag);
            return;
          }
          const activeEl = document.activeElement;
          const card = activeEl && typeof activeEl.closest === 'function' ? activeEl.closest('[data-tag-card]') : null;
          const cardId = card ? card.getAttribute('data-tag-card') : null;
          if (cardId && tagCardOpen[cardId]) {
            const tag = currentTags.find(item => item.id === cardId);
            if (tag) { requestCancelTagCard(tag); return; }
          }
          const dirtyTag = findDirtyTagCard();
          if (dirtyTag) { requestCancelTagCard(dirtyTag); return; }
          requestCloseTagManager();
          return;
        }
        if (tagEditor) { closeTagEditor(); return; }
        publish(null);
      }
      function scheduleCardNoticeDismiss(tagId, message) {
        clearTagCardNoticeTimer(tagId);
        tagCardNoticeTimers.current[tagId] = setTimeout(() => {
          delete tagCardNoticeTimers.current[tagId];
          setTagCardFeedback(prev => {
            const current = prev[tagId];
            if (!current || current.kind !== 'notice' || current.text !== message) return prev;
            const next = { ...prev };
            delete next[tagId];
            return next;
          });
        }, 5000);
      }
      async function mutateTagCard(tagId, action, params, kind, successMessage, duplicateMessage = t.tagSaveError) {
        const sessionId = activeSession.sessionId;
        if (tagInFlight.current) return { error: { code: 'busy' } };
        if (!catalog || catalog.sessionId !== sessionId || catalog.revision !== revision || view()?.sessionId !== sessionId) return { error: { code: 'stale' } };
        const controller = requestController.current;
        if (!controller || controller.signal.aborted) return { error: { code: 'stale' } };
        tagInFlight.current = true;
        setTagBusy(true);
        setTagFeedback(null);
        setTagCardBusy({ id: tagId, kind });
        try {
          const data = await requestTagAction(sessionId, action, params, controller.signal);
          if (controller.signal.aborted || view()?.sessionId !== sessionId) return { error: { code: 'stale' } };
          if (!validTagCatalog(data)) throw new Error('Invalid tag response');
          setCatalog({ sessionId, revision, ...data });
          setTagCardFeedbackFor(tagId, { kind: 'notice', text: successMessage });
          return { data };
        } catch (e) {
          if (!controller.signal.aborted && view()?.sessionId === sessionId) {
            const code = e?.code || 'network';
            const text = code === 'duplicate-name' && duplicateMessage ? duplicateMessage : t.tagSaveError;
            setTagCardFeedbackFor(tagId, { kind: 'error', text, code });
            return { error: { code, message: e?.message || '' } };
          }
          return { error: { code: 'stale' } };
        } finally {
          if (!controller.signal.aborted) {
            tagInFlight.current = false;
            if (view()?.sessionId === sessionId) {
              setTagBusy(false);
              setTagCardBusy({ id: null, kind: '' });
            }
          }
        }
      }
      async function saveTagCard(tag) {
        if (tagBusy || tagInFlight.current) return;
        const edit = tagCardEdits[tag.id] || { name: tag.name, color: tag.color };
        const name = tag.builtin === true ? tag.name : safeTagName(edit.name);
        if (!tag.builtin && !name) {
          setTagCardFeedbackFor(tag.id, { kind: 'error', text: t.tagNameInvalid, code: 'invalid-name' });
          focusTagCardAfter(tag.id);
          return;
        }
        if (!tag.builtin && currentTags.some(other => other.id !== tag.id && other.name.toLowerCase() === name.toLowerCase())) {
          setTagCardFeedbackFor(tag.id, { kind: 'error', text: t.tagDuplicate, code: 'duplicate-name' });
          focusTagCardAfter(tag.id);
          return;
        }
        const result = await mutateTagCard(tag.id, 'update', { tagId: tag.id, name, color: edit.color }, 'save', t.tagSaved, t.tagDuplicate);
        if (result.data) {
          const fresh = result.data.tags.find(item => item.id === tag.id);
          setTagCardEdits(prev => {
            const next = { ...prev };
            if (fresh) next[tag.id] = { name: fresh.name, color: fresh.color }; else delete next[tag.id];
            return next;
          });
          setTagCardOpen(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
          setTagCardDeleteId(null);
          setTagCardDiscardId(null);
          setManagerCloseTarget('');
          setTimeout(() => {
            const activeEl = document.activeElement;
            if (!activeEl || activeEl === document.body || activeEl.closest?.('[data-tag-card]')?.getAttribute('data-tag-card') === tag.id) tagCardEditRefs.current[tag.id]?.focus();
          }, 40);
          scheduleCardNoticeDismiss(tag.id, t.tagSaved);
        } else if (result.error?.code === 'duplicate-name' || result.error?.code === 'invalid-name') {
          focusTagCardAfter(tag.id);
        } else if (result.error?.code !== 'busy' && result.error?.code !== 'stale') {
          setTimeout(() => {
            const activeEl = document.activeElement;
            if (!activeEl || activeEl === document.body || activeEl.closest?.('[data-tag-card]')?.getAttribute('data-tag-card') === tag.id) tagCardSaveRefs.current[tag.id]?.focus();
          }, 40);
        }
      }
      function startTagCardDelete(tag) {
        if (!tag || isProtectedTag(tag) || tagBusy || tagInFlight.current) return;
        setTagCardDiscardId(null);
        setManagerCloseTarget('');
        setTagCardDeleteId(tag.id);
        setTimeout(() => {
          const box = tagCardConfirmBoxRefs.current[tag.id];
          if (box?.scrollIntoView) box.scrollIntoView({ block: 'nearest' });
          tagCardCancelDeleteRefs.current[tag.id]?.focus({ preventScroll: true });
        }, 50);
      }
      function cancelTagCardDelete(tagId) {
        if (tagInFlight.current || (tagCardBusy.id === tagId && tagCardBusy.kind === 'delete')) return;
        setTagCardDeleteId(null);
        setTimeout(() => tagCardDeleteRefs.current[tagId]?.focus(), 30);
      }
      async function confirmTagCardDelete(tag) {
        if (!tag || isProtectedTag(tag) || tagBusy || tagInFlight.current) return;
        const index = currentTags.findIndex(item => item.id === tag.id);
        const neighbor = currentTags[index + 1] || currentTags[index - 1] || null;
        const result = await mutateTagCard(tag.id, 'delete', { tagId: tag.id }, 'delete', t.tagDeleted, '');
        if (result.data) {
          clearTagCardNoticeTimer(tag.id);
          setTagCardOpen(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
          setTagCardEdits(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
          setTagCardFeedback(prev => { const next = { ...prev }; delete next[tag.id]; return next; });
          setTagCardDeleteId(null);
          setTagCardDiscardId(null);
          setManagerCloseTarget('');
          if (filter === tag.id) setFilter('all');
          setTimeout(() => {
            if (neighbor) tagCardEditRefs.current[neighbor.id]?.focus();
            else dialogRef.current?.querySelector('.sc-manager-head .sc-icon-button')?.focus();
          }, 60);
        } else if (result.error?.code !== 'busy' && result.error?.code !== 'stale') {
          setTimeout(() => tagCardConfirmDeleteRefs.current[tag.id]?.focus(), 40);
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
      async function checkUpdate(skill) {
        const sessionId = activeSession.sessionId;
        if (!currentCatalog || currentCatalog.sessionId !== sessionId || currentCatalog.revision !== revision || view()?.sessionId !== sessionId) return;
        const key = identity(skill);
        if (updateControllers.current.has(key)) return;
        const controller = new AbortController();
        updateControllers.current.set(key, controller);
        setUpdateChecks(prev => ({ ...prev, [key]: { sessionId, revision, phase: 'checking' } }));
        try {
          const result = await requestUpdateCheck(sessionId, key, controller.signal);
          if (controller.signal.aborted || view()?.sessionId !== sessionId) return;
          setUpdateChecks(prev => ({ ...prev, [key]: { sessionId, revision, phase: 'done', result } }));
        } catch (e) {
          if (controller.signal.aborted || view()?.sessionId !== sessionId) return;
          setUpdateChecks(prev => ({ ...prev, [key]: { sessionId, revision, phase: 'error', errorCode: typeof e?.code === 'string' ? e.code : 'request-failed' } }));
        } finally {
          if (updateControllers.current.get(key) === controller) updateControllers.current.delete(key);
        }
      }
      function updateReason(code, httpStatus) {
        if (code === 'network') return t.updateReasonNetwork;
        if (code === 'timeout') return t.updateReasonTimeout;
        if (code === 'rate-limited') return t.updateReasonRateLimited;
        if (code === 'http-error') return t.updateReasonHttp.replace('{status}', String(httpStatus ?? '—'));
        if (code === 'invalid-response') return t.updateReasonInvalid;
        if (code === 'tree-truncated') return t.updateReasonTruncated;
        if (code === 'response-too-large') return t.updateReasonTooLarge;
        if (code === 'local-unreadable' || code === 'invalid-target' || code === 'update-unsupported') return t.updateReasonLocal;
        return t.updateReasonRequest;
      }
      function updateResult(check) {
        if (check.phase === 'checking') return h('span', { className: 'sc-update-label' }, t.updateChecking);
        if (check.phase === 'error') return h('span', { className: 'sc-update-label' }, updateReason(check.errorCode));
        const result = check.result;
        if (result.status === 'unavailable') return h(React.Fragment, null,
          h('span', { className: 'sc-update-label' }, t.updateUnavailable),
          h('p', { className: 'sc-update-note' }, updateReason(result.reason, result.httpStatus)));
        const labels = { current: t.updateCurrent, 'upstream-updated': t.updateUpstream, 'local-modified': t.updateLocal, 'both-changed': t.updateBoth };
        const changeLabels = { added: t.updateAdded, removed: t.updateRemoved, modified: t.updateModified };
        const notes = [];
        if (result.locationMissing) notes.push(t.updateLocationMissing);
        else if (result.moved) notes.push(t.updateMoved.replace('{from}', result.moved.from).replace('{to}', result.moved.to));
        else if (result.upstreamChanged && result.files === null) notes.push(t.updateDiffUnavailable);
        else if (result.upstreamChanged && Array.isArray(result.files) && result.files.length === 0) notes.push(t.updateNoFileDiff);
        if (result.status === 'local-modified') notes.push(t.updateLocalNote);
        if (result.status === 'both-changed') notes.push(t.updateBothNote);
        const files = result.upstreamChanged && Array.isArray(result.files) ? result.files : [];
        const shown = files.slice(0, 50);
        const total = Number.isInteger(result.fileCount) && result.fileCount >= files.length ? result.fileCount : files.length;
        return h(React.Fragment, null,
          h('span', { className: 'sc-update-label' }, labels[result.status]),
          notes.map((note, index) => h('p', { className: 'sc-update-note', key: index }, note)),
          shown.length > 0 && h('ul', { className: 'sc-update-files', 'aria-label': t.updateFiles }, shown.map(file =>
            h('li', { key: `${file.change}:${file.path}` },
              h('span', { className: 'sc-update-change sc-update-change-' + file.change }, changeLabels[file.change]),
              h('code', null, file.path)))),
          total > shown.length && h('p', { className: 'sc-update-note sc-update-more' }, t.updateFilesMore.replace('{shown}', String(shown.length)).replace('{count}', String(total))));
      }
      const selectedSkills = draftSkills.selected(activeSession.sessionId, activeSession.input, activeSession.inputActions);
      const currentCatalog = catalog?.sessionId === activeSession.sessionId && catalog.revision === revision ? catalog : null;
      const currentDetail = detail.sessionId === activeSession.sessionId && detail.revision === revision ? detail.items : {};
      const currentTags = Array.isArray(currentCatalog?.tags) ? currentCatalog.tags : [];
      const activeFilter = filter === 'all' || filter === 'untagged' || currentTags.some(tag => tag.id === filter) ? filter : 'all';
      const chooseFilter = value => setFilter(current => current === value ? 'all' : value);
      const filteredSkills = (currentCatalog?.skills || []).filter(skill => matchesTagFilter(skill, activeFilter, currentTags));
      const skills = rankSkills(filteredSkills, search, { tags: currentTags, language });
      const btn = (label, click, className = 'sc-button', extra = {}) => h('button', { type: 'button', className, onClick: click, ...extra }, label);
      const tagPill = tag => h('span', { className: 'sc-tag sc-tag-' + tag.color, key: tag.id }, tag.name);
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
        h('div', { className: 'sc-backdrop', onClick: requestCloseDrawer }),
        h('aside', { className: 'sc-drawer', role: 'dialog', 'aria-modal': true, 'aria-label': t.title, tabIndex: -1, ref: dialogRef },
          h('header', { className: 'sc-header' }, h('div', null, h('div', { className: 'sc-eyebrow' }, 'WORKSPACE / SKILLS'), h('h2', null, t.title), h('p', null, t.subtitle)),
            h('div', { className: 'sc-header-actions' },
              h('div', { className: 'sc-language', role: 'group', 'aria-label': 'Language / 语言' }, ['zh', 'en'].map(value => btn(value === 'zh' ? '中文' : 'English', () => setLanguage(value), 'sc-language-button' + (language === value ? ' sc-language-active' : ''), { key: value, 'aria-pressed': language === value }))),
              btn('×', requestCloseDrawer, 'sc-close', { 'aria-label': t.close }))),
          h('div', { className: 'sc-controls' },
            h('input', { className: 'sc-search', type: 'search', placeholder: t.search, value: search, onChange: e => setSearch(e.target.value), 'aria-label': t.search }),
            h(FilterBar, { tags: currentTags, activeFilter, disabled: !currentCatalog || loading || tagBusy, language, t, onChoose: chooseFilter, onManage: openTagManager })),
          h('div', { className: 'sc-countbar' },
            h('div', { className: 'sc-count' }, h('span', null, loading ? t.loading : language === 'zh' ? `共 ${skills.length} 个 Skill` : `${skills.length} skills`), h('div', { className: 'sc-count-actions' },
              btn(summaryLabel, () => summarizeMissing(), 'sc-text-button', { disabled: !currentCatalog || !currentCatalog.complete || loading || !Number.isSafeInteger(summaryPending) || summaryPending <= 0 || summaryBusy || tagBusy }),
              summaryBusy && btn(t.stopSummarizing, () => stopSummaries(), 'sc-text-button'),
              btn(t.refresh, () => refreshCatalog(), 'sc-text-button')))),
          h('div', { className: 'sc-results' },
            summaryMessage && h('p', { className: summaryAlert ? 'sc-alert' : 'sc-notice', role: summaryAlert ? 'alert' : 'status' }, summaryMessage),
            error && h('p', { className: 'sc-alert', role: 'alert' }, error),
            notice && h('p', { className: 'sc-notice', role: 'status' }, notice),
            selectedSkills.length > 0 && h('div', { className: 'sc-draft-skills', 'aria-label': language === 'zh' ? '当前草稿中的 Skill' : 'Skills in the current draft' }, selectedSkills.map(name =>
              h('span', { className: 'sc-draft-skill', key: name }, `/${name}`, btn(t.cancel, () => cancel(name), 'sc-cancel', { 'aria-label': `${t.cancel} /${name}` })))),
            currentCatalog && !currentCatalog.complete && h('p', { className: 'sc-alert' }, t.incomplete),
            !loading && !error && !skills.length && h('div', { className: 'sc-empty' }, currentCatalog?.skills?.length ? t.emptyMatch : t.emptyCatalog),
            skills.map(skill => {
              const localized = summary(skill, language);
              const open = currentDetail[skill.name];
              const evidence = safeEvidence(skill);
              const install = skill.provenance?.install;
              const installUrl = safeInstallUrl(install?.url);
              const installedAt = typeof install?.installedAt === 'string' && !Number.isNaN(Date.parse(install.installedAt)) ? new Date(install.installedAt).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US') : '';
              const skillTags = tagsForSkill(skill, currentTags);
              const skillKey = identity(skill);
              const editorOpen = tagEditor === skillKey;
              const panelLabel = t.tagPanelFor.replace('{name}', skill.name);
              const choices = currentTags.filter(tag => !tag.builtin || skill.source === 'bundled' || skillTags.some(item => item.id === tag.id));
              const savedIds = skillTags.filter(tag => !tag.builtin).map(tag => tag.id);
              const draftIds = editorOpen && tagDraft && tagDraft.key === skillKey ? tagDraft.selected : savedIds;
              const draftChanged = !sameTagIds(draftIds, savedIds);
              const canSave = draftChanged || !!safeTagName(newTag.name);
              const updateAvailable = skill.source === 'user-agents' && skill.provenance?.kind === 'third-party' && install?.sourceType === 'github' && typeof skill.provenance?.modified === 'boolean';
              const updateCheck = updateAvailable && updateChecks[skillKey]?.sessionId === activeSession.sessionId && updateChecks[skillKey]?.revision === revision ? updateChecks[skillKey] : null;
              const checkingUpdate = updateCheck?.phase === 'checking';
              return h('article', { className: 'sc-card', key: skillKey },
                h('div', { className: 'sc-card-head' }, h('div', null, h('div', { className: 'sc-name' }, skill.name), h('div', { className: 'sc-origin' }, sourceNames[language][skill.source] || t.unknownSource)), btn(t.explain + ' ' + (open ? '⌃' : '⌄'), () => expand(skill), 'sc-text-button', { 'aria-expanded': !!open })),
                localized.languageNotice && h('p', { className: 'sc-language-note', role: 'status' }, t[localized.languageNotice]),
                h('p', { className: 'sc-description' }, localized.brief || t.descriptionEmpty),
                h('div', { className: 'sc-tag-row' },
                  skillTags.length > 0 && h('div', { className: 'sc-tag-pills' }, skillTags.map(tag => tagPill(tag))),
                  btn(t.addTag, () => toggleTagEditor(skill), 'sc-tag-add' + (editorOpen ? ' sc-tag-add-open' : ''), { 'aria-expanded': editorOpen, 'aria-label': `${t.addTag} ${skill.name}` })),
                editorOpen && h('div', { className: 'sc-tag-panel', role: 'group', 'aria-label': panelLabel },
                  h('div', { className: 'sc-tag-panel-head' }, h('strong', null, panelLabel), btn('×', closeTagEditor, 'sc-icon-button', { 'aria-label': t.closePanel })),
                  h('p', { className: 'sc-tag-hint' }, t.tagPanelHint),
                  h('div', { className: 'sc-tag-options' }, choices.map(tag => {
                    const locked = tag.builtin === true;
                    const checked = locked ? skillTags.some(item => item.id === tag.id) : draftIds.includes(tag.id);
                    return h('label', { key: tag.id, className: 'sc-tag-option' + (locked ? ' sc-tag-option-locked' : '') + (checked ? ' sc-tag-option-on' : '') },
                      h('input', { type: 'checkbox', checked, disabled: locked || tagBusy, onChange: () => toggleSkillTag(skill, tag) }),
                      tagPill(tag));
                  })),
                  h('div', { className: 'sc-tag-create' },
                    h('input', { className: 'sc-tag-name-input', type: 'text', placeholder: t.newTagName, 'aria-label': t.newTagName, maxLength: 12, value: newTag.name, disabled: tagBusy, onChange: e => setNewTag(prev => ({ ...prev, name: e.target.value })), onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); saveSkillTags(skill); } } }),
                    h('div', { className: 'sc-swatches', role: 'radiogroup', 'aria-label': t.tagColor }, TAG_COLORS.map(color => h('button', { key: color, type: 'button', role: 'radio', 'aria-checked': newTag.color === color, 'aria-label': colorLabels[language][color], title: colorLabels[language][color], disabled: tagBusy, className: 'sc-swatch sc-swatch-' + color + (newTag.color === color ? ' sc-swatch-active' : ''), onClick: () => setNewTag(prev => ({ ...prev, color })) })))),
                  h('div', { className: 'sc-tag-actions' },
                    btn(t.saveTag, () => saveSkillTags(skill), 'sc-tag-create-button sc-tag-save-button', { disabled: tagBusy || !canSave })),
                  tagFeedback && h('p', { className: tagFeedback.kind === 'error' ? 'sc-alert' : 'sc-notice', role: tagFeedback.kind === 'error' ? 'alert' : 'status' }, tagFeedback.text)),
                evidence && h('p', { className: 'sc-evidence' }, t.evidence + evidence),
                install && h('div', { className: 'sc-install' },
                  h('span', null, t.installedFrom),
                  installUrl ? h('a', { href: installUrl, target: '_blank', rel: 'noopener noreferrer' }, String(install.label || installUrl)) : h('span', null, String(install.label || '')),
                  installedAt && h('small', null, t.installedAt + installedAt),
                  skill.provenance?.modified === true && h('span', { className: 'sc-modified' }, t.modifiedAfterInstall)),
                updateAvailable && h('div', { className: 'sc-update' },
                  btn(checkingUpdate ? t.updateChecking : updateCheck ? t.recheckUpdate : t.checkUpdate, () => checkUpdate(skill), 'sc-update-button', { disabled: checkingUpdate, 'aria-busy': checkingUpdate || undefined, title: t.updateHint, 'aria-label': `${checkingUpdate ? t.updateChecking : updateCheck ? t.recheckUpdate : t.checkUpdate} ${skill.name}` }),
                  updateCheck && h('div', { className: 'sc-update-result' + (updateCheck.phase === 'error' ? ' sc-update-error' : updateCheck.phase === 'done' ? ' sc-update-' + updateCheck.result.status : ''), role: updateCheck.phase === 'error' || updateCheck.result?.status === 'unavailable' ? 'alert' : 'status' }, updateResult(updateCheck))),
                h('div', { className: 'sc-card-foot' },
                  skill.canUse ? btn(selectedSkills.includes(skill.name) ? t.duplicate : t.use, () => use(skill), 'sc-use', { disabled: selectedSkills.includes(skill.name) }) : h('span', { className: 'sc-unavailable' }, t.unavailable)),
                open && h('div', { className: 'sc-detail' }, open.loading ? t.detailLoading : open.error ? open.error : h(React.Fragment, null,
                  language === 'zh' && localized.description && localized.description !== localized.brief && hasChinese(localized.description) && h(React.Fragment, null,
                    h('div', { className: 'sc-detail-label' }, t.detail), h('p', null, localized.description)),
                  localized.whenToUse && h('p', null, t.applicable + localized.whenToUse),
                  h('div', { className: 'sc-detail-label' }, t.how), h('p', null, skill.canUse ? (language === 'zh' ? `发送以 /${skill.name} 开头的消息即可在该轮使用；不会影响后续消息。` : `Start a message with /${skill.name} to use it for that turn only.`) : (language === 'zh' ? '此 Skill 不支持用户手动触发。' : 'This skill cannot be invoked manually.')),
                  h('div', { className: 'sc-detail-label' }, t.body), h('p', { className: 'sc-original-note' }, t.original), h('pre', null, open.body || t.bodyEmpty))));
            })),
          h('footer', { className: 'sc-footer' }, t.footer),
          tagManager && currentCatalog && h('section', { className: 'sc-tag-manager', role: 'region', 'aria-label': t.manageTags },
            h('div', { className: 'sc-manager-head' }, h('div', null, h('div', { className: 'sc-eyebrow' }, 'WORKSPACE / TAGS'), h('h3', null, t.manageTags)), btn('×', requestCloseTagManager, 'sc-icon-button', { 'aria-label': t.closeManager })),
            h('div', { className: 'sc-manager-fixed' },
              tagFeedback && h('p', { className: tagFeedback.kind === 'error' ? 'sc-alert' : 'sc-notice', role: tagFeedback.kind === 'error' ? 'alert' : 'status' }, tagFeedback.text),
              h('section', { className: 'sc-manager-create', 'aria-label': t.managerNewTag },
                h('div', { className: 'sc-manager-create-head' },
                  h('span', { className: 'sc-manager-create-mark', 'aria-hidden': 'true' }, '+'),
                  h('strong', null, t.managerNewTag)),
                h('p', { className: 'sc-tag-hint' }, t.managerNewTagHint),
                h('div', { className: 'sc-manager-create-row' },
                  h('input', { ref: managerInputRef, className: 'sc-manager-create-input', type: 'text', placeholder: t.newTagName, 'aria-label': t.newTagName, maxLength: 12, autoComplete: 'off', spellCheck: false, value: managerNewTag.name, disabled: tagBusy, onChange: e => setManagerNewTag(prev => ({ ...prev, name: e.target.value })), onKeyDown: e => { if (e.key === 'Enter') { e.preventDefault(); createManagedTag(); } } }),
                  btn(t.createGlobalTag, createManagedTag, 'sc-manager-create-submit', { disabled: tagBusy || !safeTagName(managerNewTag.name) })),
                h('div', { className: 'sc-manager-colors', role: 'radiogroup', 'aria-label': t.tagColor }, TAG_COLORS.map((color, index) => h('button', {
                  key: color, ref: el => { managerColorRefs.current[index] = el; }, type: 'button', role: 'radio', tabIndex: managerNewTag.color === color ? 0 : -1,
                  'aria-checked': managerNewTag.color === color, 'aria-label': colorLabels[language][color], title: colorLabels[language][color], disabled: tagBusy,
                  className: 'sc-manager-color sc-tag-' + color + (managerNewTag.color === color ? ' sc-manager-color-on' : ''),
                  onClick: () => setManagerNewTag(prev => ({ ...prev, color })),
                  onKeyDown: e => {
                    let next = null;
                    if (e.key in colorStepKeys) next = (index + colorStepKeys[e.key] + TAG_COLORS.length) % TAG_COLORS.length;
                    else if (e.key === 'Home') next = 0;
                    else if (e.key === 'End') next = TAG_COLORS.length - 1;
                    if (next === null) return;
                    e.preventDefault();
                    setManagerNewTag(prev => ({ ...prev, color: TAG_COLORS[next] }));
                    setTimeout(() => managerColorRefs.current[next]?.focus(), 0);
                  },
                }))))),
            h('div', { className: 'sc-manager-scroll' },
              h('div', { className: 'sc-manager-list sc-tagcard-list' }, currentTags.map(tag => {
                const edit = tagCardEdits[tag.id] || { name: tag.name, color: tag.color };
                const protectedTag = isProtectedTag(tag);
                const usage = Number.isSafeInteger(tag.usageCount) ? tag.usageCount : 0;
                const open = tagCardOpen[tag.id] === true;
                const busy = tagCardBusy.id === tag.id;
                const busySave = busy && tagCardBusy.kind === 'save';
                const busyDelete = busy && tagCardBusy.kind === 'delete';
                const confirming = tagCardDeleteId === tag.id && !protectedTag;
                const discarding = tagCardDiscardId === tag.id;
                const dirty = isTagCardDirty(tag, edit);
                const validName = tag.builtin === true || !!safeTagName(edit.name);
                const canSave = dirty && validName && !busy;
                const fb = tagCardFeedback[tag.id];
                const lockText = tag.builtin === true ? t.builtinLocked : t.presetLocked;
                return h('div', { className: 'sc-tagcard' + (open ? ' sc-tagcard-open' : '') + (busy ? ' sc-tagcard-busy' : ''), key: tag.id, 'data-tag-card': tag.id, 'aria-busy': busy || undefined },
                  !open && h('div', { className: 'sc-tagcard-summary-row' },
                    h('span', { className: 'sc-tagcard-dot sc-tag-' + tag.color, 'aria-hidden': true }),
                    h('div', { className: 'sc-tagcard-summary-main' },
                      h('div', { className: 'sc-tagcard-summary-title' }, tag.name),
                      h('div', { className: 'sc-tagcard-summary-meta' },
                        h('span', null, t.tagUsage.replace('{count}', String(usage))),
                        protectedTag && h('span', { className: 'sc-tagcard-meta-lock' }, lockText),
                        fb && fb.kind === 'notice' && h('span', { className: 'sc-tagcard-status sc-tagcard-status-saved', role: 'status' }, fb.text + ' ✓'))),
                    btn(tag.builtin === true ? t.editTagColor : t.editTag, () => openTagCard(tag), 'sc-tagcard-edit-btn', { ref: el => { tagCardEditRefs.current[tag.id] = el; }, 'aria-expanded': false, 'aria-controls': 'sc-tag-edit-' + tag.id, 'aria-disabled': tagBusy || undefined })),
                  open && h('div', { className: 'sc-tagcard-editor', id: 'sc-tag-edit-' + tag.id },
                    h('div', { className: 'sc-tagcard-field-row' },
                      h('label', { className: 'sc-tagcard-label', htmlFor: 'sc-tag-name-' + tag.id }, t.tagFieldName),
                      h('input', {
                        id: 'sc-tag-name-' + tag.id, ref: el => { tagCardNameRefs.current[tag.id] = el; }, className: 'sc-tagcard-input', type: 'text', maxLength: 12, autoComplete: 'off', spellCheck: false,
                        value: tag.builtin === true ? tag.name : edit.name, readOnly: tag.builtin === true || busySave, 'aria-readonly': tag.builtin === true || undefined,
                        'aria-invalid': fb && fb.kind === 'error' ? true : undefined, 'aria-describedby': fb && fb.kind === 'error' ? 'sc-tag-err-' + tag.id : undefined,
                        onChange: e => { if (tag.builtin !== true && !busySave) editTagCardDraft(tag, { name: e.target.value }); },
                        onKeyDown: e => { if (e.key === 'Enter' && !(e.nativeEvent && e.nativeEvent.isComposing) && e.keyCode !== 229) { e.preventDefault(); if (canSave) saveTagCard(tag); } },
                      })),
                    fb && fb.kind === 'error' && h('p', { id: 'sc-tag-err-' + tag.id, className: 'sc-tagcard-error', role: 'alert' }, fb.text),
                    h('div', { className: 'sc-tagcard-field-block' },
                      h('span', { className: 'sc-tagcard-label', id: 'sc-tag-color-label-' + tag.id }, t.tagFieldColor),
                      h('div', { className: 'sc-tagcard-palette', role: 'radiogroup', 'aria-labelledby': 'sc-tag-color-label-' + tag.id, 'aria-label': t.tagColor + ' · ' + tag.name },
                        TAG_COLORS.map((color, index) => {
                          const on = edit.color === color;
                          return h('button', {
                            key: color, ref: el => { tagCardSwatchRefs.current[tag.id + ':' + color] = el; }, type: 'button', role: 'radio', 'aria-checked': on, 'aria-label': colorLabels[language][color], title: colorLabels[language][color],
                            tabIndex: on ? 0 : -1, disabled: busySave || undefined, 'aria-disabled': busySave || undefined,
                            className: 'sc-tagcard-swatch sc-tag-' + color + (on ? ' sc-tagcard-swatch-on' : ''),
                            onClick: () => { if (!busySave) editTagCardDraft(tag, { color }); },
                            onKeyDown: e => {
                              let next = null;
                              if (e.key in tagCardColorStepKeys) next = (index + tagCardColorStepKeys[e.key] + TAG_COLORS.length) % TAG_COLORS.length;
                              else if (e.key === 'Home') next = 0;
                              else if (e.key === 'End') next = TAG_COLORS.length - 1;
                              if (next === null) return;
                              e.preventDefault(); if (busySave) return;
                              const nextColor = TAG_COLORS[next];
                              editTagCardDraft(tag, { color: nextColor });
                              setTimeout(() => tagCardSwatchRefs.current[tag.id + ':' + nextColor]?.focus(), 0);
                            },
                          });
                        }))),
                    h('div', { className: 'sc-tagcard-summary-meta sc-tagcard-editor-meta' },
                      h('span', null, t.tagUsage.replace('{count}', String(usage))),
                      protectedTag && h('span', { className: 'sc-tagcard-meta-lock' }, lockText),
                      dirty && h('span', { className: 'sc-tagcard-status sc-tagcard-status-dirty', role: 'status' }, t.tagUnsavedShort)),
                    confirming ? h('div', { ref: el => { tagCardConfirmBoxRefs.current[tag.id] = el; }, className: 'sc-tagcard-confirm', role: 'alertdialog', 'aria-label': t.deleteTagTitle.replace('{name}', tag.name), 'aria-describedby': 'sc-tag-confirm-text-' + tag.id },
                      h('p', { className: 'sc-tagcard-confirm-title' }, t.deleteTagTitle.replace('{name}', tag.name)),
                      h('p', { className: 'sc-tagcard-confirm-text', id: 'sc-tag-confirm-text-' + tag.id }, t.deleteTagWarning.replace('{count}', String(usage))),
                      h('div', { className: 'sc-tagcard-actions sc-tagcard-confirm-actions' },
                        btn(t.cancel, () => cancelTagCardDelete(tag.id), 'sc-tagcard-btn sc-tagcard-btn-text', { ref: el => { tagCardCancelDeleteRefs.current[tag.id] = el; }, 'aria-disabled': busyDelete || undefined }),
                        btn(busyDelete ? t.tagDeleting : t.confirmDelete, () => confirmTagCardDelete(tag), 'sc-tagcard-btn sc-tagcard-btn-danger', { ref: el => { tagCardConfirmDeleteRefs.current[tag.id] = el; }, 'aria-disabled': busyDelete || undefined, 'aria-busy': busyDelete || undefined })))
                      : discarding ? h('div', { ref: el => { tagCardConfirmBoxRefs.current[tag.id] = el; }, className: 'sc-tagcard-guard', role: 'alertdialog', 'aria-label': t.tagUnsaved },
                        h('span', { className: 'sc-tagcard-guard-text' }, t.tagUnsaved),
                        h('div', { className: 'sc-tagcard-guard-actions' },
                          btn(t.tagKeepEditing, () => keepEditingTagCard(tag), 'sc-tagcard-btn sc-tagcard-btn-text', { ref: el => { tagCardKeepRefs.current[tag.id] = el; } }),
                          btn(t.tagDiscard, () => discardTagCardChanges(tag), 'sc-tagcard-btn sc-tagcard-btn-danger-text', { ref: el => { tagCardDiscardRefs.current[tag.id] = el; } })))
                      : h('div', { className: 'sc-tagcard-actions' },
                        h('div', { className: 'sc-tagcard-actions-main' },
                          btn(busySave ? t.tagSaving : t.saveTag, () => saveTagCard(tag), 'sc-tagcard-btn sc-tagcard-btn-primary', { ref: el => { tagCardSaveRefs.current[tag.id] = el; }, disabled: !busySave && !canSave, 'aria-disabled': busySave || undefined, 'aria-busy': busySave || undefined }),
                          btn(t.cancel, () => requestCancelTagCard(tag), 'sc-tagcard-btn sc-tagcard-btn-text', { ref: el => { tagCardCancelDeleteRefs.current[tag.id] = el; }, 'aria-disabled': busySave || undefined, tabIndex: busySave ? -1 : undefined })),
                        !protectedTag && btn(t.deleteTag, () => startTagCardDelete(tag), 'sc-tagcard-btn sc-tagcard-btn-danger-text', { ref: el => { tagCardDeleteRefs.current[tag.id] = el; }, 'aria-disabled': busySave || undefined, tabIndex: busySave ? -1 : undefined })))
                );
              }))))));
    }
    const css = `
.sc-trigger{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-width:30px;height:30px;box-sizing:border-box;padding:0 8px;white-space:nowrap;font:inherit;font-size:13px;color:var(--dsw-alias-label-secondary);border:0;border-radius:8px;background:transparent;cursor:pointer}.sc-trigger svg{flex:none}.sc-trigger:hover,.sc-trigger-on{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.sc-layer{position:fixed;inset:0;z-index:1200;pointer-events:none;font-family:inherit;color:var(--dsw-alias-label-primary)}.sc-backdrop{position:absolute;inset:0;pointer-events:auto;background:rgba(18,23,35,.16)}.sc-drawer{position:absolute;right:0;top:0;bottom:0;width:min(480px,100vw);pointer-events:auto;display:flex;flex-direction:column;background:var(--dsw-alias-bg-layer-1);border-left:1px solid var(--dsw-alias-border-l1);box-shadow:-18px 0 48px rgba(15,20,35,.16)}
.sc-header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;padding:56px 28px 22px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-header>div:first-child{min-width:0}.sc-eyebrow{color:var(--dsw-alias-brand-primary);font-size:12px;font-weight:700;letter-spacing:.17em}.sc-header h2{font-size:27px;font-weight:650;letter-spacing:-.035em;margin:9px 0 6px}.sc-header p{font-size:13px;color:var(--dsw-alias-label-secondary);margin:0}.sc-header-actions{display:flex;align-items:flex-start;gap:10px;flex-shrink:0}.sc-language{display:flex;gap:2px;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2)}.sc-language-button{padding:5px 7px;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}.sc-language-active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary);font-weight:650}.sc-trigger:focus-visible,.sc-language-button:focus-visible,.sc-filter:focus-visible,.sc-text-button:focus-visible,.sc-close:focus-visible,.sc-use:focus-visible,.sc-select:focus-visible,.sc-search:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.sc-close{border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:26px;cursor:pointer;padding:0 4px}
.sc-controls{padding:18px 24px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-search{box-sizing:border-box;width:100%;height:38px;background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);border-radius:9px;padding:0 12px;font:inherit;font-size:14px;outline:none}.sc-search:focus,.sc-select:focus{border-color:var(--dsw-alias-brand-primary)}.sc-filter-row{position:relative;padding-top:13px}.sc-filters{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}.sc-filters-measure{position:absolute;left:0;top:0;width:100%;height:0;overflow:visible;visibility:hidden;pointer-events:none}.sc-filter{flex:0 0 auto;white-space:nowrap;padding:6px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}.sc-selected{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2)}
.sc-countbar{flex:none;padding:11px 24px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}.sc-results{flex:1;overflow-y:auto;padding:18px 24px 32px}.sc-count{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary);font-size:13px}.sc-count-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px 12px}.sc-text-button{border:0;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:13px;cursor:pointer}.sc-text-button:disabled{opacity:.48;cursor:default}.sc-install{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:8px 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}.sc-install a{color:var(--dsw-alias-brand-primary);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}.sc-install small{font-size:11px}.sc-modified{padding:2px 6px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);font-weight:600}.sc-select:disabled{opacity:.6;cursor:default}.sc-alert,.sc-notice{padding:10px 12px;border-radius:8px;font-size:13px;background:var(--dsw-alias-bg-layer-2)}.sc-alert{color:var(--dsw-alias-state-error-primary)}.sc-notice{color:var(--dsw-alias-brand-primary)}.sc-empty{text-align:center;color:var(--dsw-alias-label-secondary);padding:65px 10px;font-size:14px}
.sc-draft-skills{display:flex;flex-wrap:wrap;gap:7px;padding:10px 0 14px}.sc-draft-skill{display:inline-flex;align-items:center;gap:7px;padding:4px 6px 4px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary);font-size:13px}.sc-cancel{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font:inherit;font-size:12px;padding:2px 4px;border-radius:4px}.sc-cancel:hover{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-1)}.sc-cancel:focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}.sc-use:disabled{opacity:.6;cursor:default}.sc-card{border:1px solid var(--dsw-alias-border-l1);border-radius:13px;padding:16px;margin-bottom:10px;background:var(--dsw-alias-bg-base)}.sc-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.sc-name{font-size:17px;font-weight:650;overflow-wrap:anywhere}.sc-origin{margin-top:7px;font-size:12px;color:var(--dsw-alias-label-secondary)}.sc-badge{padding:2px 6px;border-radius:4px;background:var(--dsw-alias-bg-layer-2)}.sc-bundled{color:var(--dsw-alias-brand-primary)}.sc-description{font-size:15px;line-height:1.55;margin:10px 0 8px}.sc-language-note{display:inline-block;margin:12px 0 0;padding:3px 7px;border-radius:5px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px}.sc-evidence,.sc-original-note{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.5}.sc-evidence{margin:8px 0;overflow-wrap:anywhere}.sc-original-note{margin:5px 0}.sc-when{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5;margin:0 0 10px}.sc-card-foot{display:flex;align-items:center;justify-content:space-between;padding-top:10px;gap:10px}.sc-use{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);border:0;border-radius:7px;padding:7px 14px;font:inherit;font-size:13px;cursor:pointer}.sc-unavailable{color:var(--dsw-alias-label-secondary);font-size:12px}.sc-select{max-width:160px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);border-radius:7px;padding:6px;font:inherit;font-size:12px}.sc-detail{margin-top:14px;padding-top:13px;border-top:1px solid var(--dsw-alias-border-l1);font-size:13px;line-height:1.6}.sc-detail-label{font-weight:650;color:var(--dsw-alias-brand-primary);margin-top:10px}.sc-detail pre{max-height:240px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:12px;background:var(--dsw-alias-bg-layer-2);padding:12px;border-radius:7px}.sc-footer{padding:12px 25px;border-top:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}
@media(max-width:440px){.sc-header{padding:56px 16px 16px;flex-wrap:wrap}.sc-header-actions{margin-left:auto}.sc-controls{padding:14px 16px}.sc-countbar{padding:10px 16px}.sc-results{padding:14px 16px 24px}.sc-footer{padding:10px 16px}}
.sc-tag-red{--tag-c:#ef4444}.sc-tag-orange{--tag-c:#f97316}.sc-tag-amber{--tag-c:#f59e0b}.sc-tag-yellow{--tag-c:#eab308}.sc-tag-lime{--tag-c:#84cc16}.sc-tag-green{--tag-c:#22c55e}.sc-tag-emerald{--tag-c:#10b981}.sc-tag-teal{--tag-c:#14b8a6}.sc-tag-cyan{--tag-c:#06b6d4}.sc-tag-sky{--tag-c:#0ea5e9}.sc-tag-blue{--tag-c:#3b82f6}.sc-tag-indigo{--tag-c:#6366f1}.sc-tag-violet{--tag-c:#8b5cf6}.sc-tag-purple{--tag-c:#a855f7}.sc-tag-pink{--tag-c:#ec4899}.sc-tag-slate{--tag-c:#64748b}
.sc-swatch-red{background:#ef4444}.sc-swatch-orange{background:#f97316}.sc-swatch-amber{background:#f59e0b}.sc-swatch-yellow{background:#eab308}.sc-swatch-lime{background:#84cc16}.sc-swatch-green{background:#22c55e}.sc-swatch-emerald{background:#10b981}.sc-swatch-teal{background:#14b8a6}.sc-swatch-cyan{background:#06b6d4}.sc-swatch-sky{background:#0ea5e9}.sc-swatch-blue{background:#3b82f6}.sc-swatch-indigo{background:#6366f1}.sc-swatch-violet{background:#8b5cf6}.sc-swatch-purple{background:#a855f7}.sc-swatch-pink{background:#ec4899}.sc-swatch-slate{background:#64748b}
.sc-tag{display:inline-flex;align-items:center;max-width:100%;padding:3px 9px;border-radius:999px;font-size:12px;line-height:1.35;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1)}
@supports (color:color-mix(in srgb,red 10%,transparent)){.sc-tag{color:color-mix(in srgb,var(--tag-c,var(--dsw-alias-brand-primary)) 72%,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--tag-c,var(--dsw-alias-brand-primary)) 12%,transparent);border-color:color-mix(in srgb,var(--tag-c,var(--dsw-alias-brand-primary)) 30%,transparent)}}
.sc-tag-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:9px 0 2px}.sc-tag-pills{display:flex;flex-wrap:wrap;gap:5px;min-width:0}.sc-tag-add{flex:none;padding:4px 10px;border:1px dashed var(--dsw-alias-border-l2);border-radius:999px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:1.35;cursor:pointer}.sc-tag-add:hover,.sc-tag-add-open{background:var(--dsw-alias-bg-layer-2);border-style:solid;border-color:var(--dsw-alias-brand-primary)}
.sc-tag-panel{margin-top:10px;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}.sc-tag-panel-head,.sc-manager-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px}.sc-tag-panel-head{align-items:center}.sc-tag-panel-head strong{font-size:13px;overflow-wrap:anywhere}.sc-icon-button{flex:none;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:22px;line-height:1;padding:0 4px;cursor:pointer;border-radius:5px}.sc-icon-button:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1)}.sc-tag-hint{font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary);margin:4px 0 9px}
.sc-tag-options{display:flex;flex-wrap:wrap;gap:6px}.sc-tag-option{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:4px 8px 4px 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);font-size:12px;cursor:pointer;user-select:none}.sc-tag-option input{margin:0;accent-color:var(--dsw-alias-brand-primary);cursor:inherit}.sc-tag-option .sc-tag{padding:0;border-color:transparent;background:transparent}.sc-tag-option-on{border-color:var(--dsw-alias-border-l2)}.sc-tag-option-locked{cursor:default;opacity:.82}
.sc-tag-create{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:10px;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l1)}.sc-tag-actions{display:flex;justify-content:flex-start;margin-top:8px}.sc-tag-name-input,.sc-manager-name{box-sizing:border-box;height:30px;padding:0 8px;font:inherit;font-size:12px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:7px;outline:none}.sc-tag-name-input{flex:1 1 150px;min-width:0}.sc-tag-name-input:focus,.sc-manager-name:focus{border-color:var(--dsw-alias-brand-primary)}.sc-tag-name-input::placeholder{color:var(--dsw-alias-label-secondary)}
.sc-swatches{display:flex;flex-wrap:wrap;align-items:center;gap:4px}.sc-swatch{flex:none;box-sizing:border-box;width:18px;height:18px;padding:0;border:2px solid transparent;border-radius:50%;cursor:pointer;box-shadow:inset 0 0 0 1px rgba(0,0,0,.08)}.sc-swatch:hover{transform:scale(1.12)}.sc-swatch-active{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}.sc-swatch:disabled,.sc-tag-create-button:disabled,.sc-tag-save:disabled,.sc-tag-delete:disabled,.sc-delete-button:disabled{opacity:.5;cursor:default}.sc-tag-create-button{height:30px;padding:0 12px;border:0;border-radius:7px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:12px;font-weight:550;cursor:pointer}
.sc-filter-tag{color:color-mix(in srgb,var(--tag-c) 75%,var(--dsw-alias-label-primary))}.sc-filter-tag.sc-selected{border-color:var(--tag-c);color:color-mix(in srgb,var(--tag-c) 70%,var(--dsw-alias-label-primary));background:color-mix(in srgb,var(--tag-c) 14%,transparent)}.sc-manage-tags{flex-shrink:0;border-style:dashed;color:var(--dsw-alias-brand-primary);font-weight:550}.sc-manage-tags:disabled{opacity:.48;cursor:default}
.sc-tag-manager{position:absolute;inset:0;z-index:3;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}.sc-manager-head{flex:none;padding:56px 24px 14px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-manager-head h3{font-size:22px;font-weight:650;letter-spacing:-.02em;margin:7px 0 0}.sc-manager-fixed{flex:none;padding:16px 24px 15px;border-bottom:1px solid var(--dsw-alias-border-l1)}.sc-manager-fixed .sc-alert,.sc-manager-fixed .sc-notice{margin:0 0 12px}.sc-manager-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 24px 26px;box-sizing:border-box}
.sc-manager-create-head{display:flex;align-items:center;gap:5px}.sc-manager-create-mark{font-size:15px;line-height:1;color:var(--dsw-alias-label-tertiary)}.sc-manager-create-head strong{font-size:12px;font-weight:600;letter-spacing:.05em;color:var(--dsw-alias-label-secondary)}.sc-manager-create .sc-tag-hint{margin:4px 0 0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.sc-manager-create-row{display:flex;align-items:center;gap:8px;margin-top:12px}.sc-manager-create-input{flex:1;min-width:0;box-sizing:border-box;height:32px;padding:0 10px;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md,8px);outline:none}.sc-manager-create-input::placeholder{color:var(--dsw-alias-label-secondary)}.sc-manager-create-input:focus{border-color:var(--dsw-alias-state-business-primary)}.sc-manager-create-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}.sc-manager-create-input:disabled{opacity:.4;cursor:default}
.sc-manager-create-submit{flex:none;height:32px;padding:0 14px;border:0;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-button-ghost-active-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:550;line-height:20px;cursor:pointer}.sc-manager-create-submit:not(:disabled):hover{background:var(--dsw-alias-button-ghost-active-hover)}.sc-manager-create-submit:disabled{opacity:.4;cursor:default}.sc-manager-create-submit:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.sc-manager-colors{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:12px}.sc-manager-color{flex:none;box-sizing:border-box;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:var(--tag-c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.14);cursor:pointer}.sc-manager-color:not(:disabled):hover{transform:scale(1.12)}.sc-manager-color-on{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}.sc-manager-color:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}.sc-manager-color:disabled{opacity:.4;cursor:default}
.sc-manager-list{display:flex;flex-direction:column}
.sc-manager-tag{padding:12px;margin-bottom:10px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base)}.sc-manager-top{display:flex;align-items:center;gap:8px}.sc-manager-name{flex:1;min-width:0;font-size:13px}.sc-manager-name:read-only{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}.sc-manager-meta{display:flex;flex-wrap:wrap;gap:4px 10px;margin:7px 0;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:1.5}.sc-manager-lock{color:var(--dsw-alias-label-secondary)}.sc-manager-actions{display:flex;align-items:center;gap:8px;margin-top:10px}.sc-tag-save{height:28px;padding:0 12px;border:0;border-radius:7px;background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:12px;font-weight:550;cursor:pointer}.sc-tag-delete{border:0;background:transparent;color:var(--dsw-alias-state-error-primary);font:inherit;font-size:12px;padding:5px 8px;border-radius:6px;cursor:pointer}.sc-tag-delete:hover,.sc-tag-delete-on{background:var(--dsw-alias-bg-layer-2)}
.sc-delete-confirm{margin-top:10px;padding:10px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 35%,transparent);border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 7%,transparent)}.sc-delete-title{font-size:13px;font-weight:600;margin:0 0 3px}.sc-delete-warning{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);margin:0 0 8px}.sc-delete-actions{display:flex;justify-content:flex-end;align-items:center;gap:10px}.sc-delete-button{padding:5px 10px;border:0;border-radius:6px;background:var(--dsw-alias-state-error-primary);color:#fff;font:inherit;font-size:12px;cursor:pointer}
.sc-tagcard{--sc-tag-danger:var(--dsw-alias-state-error-primary);box-sizing:border-box;margin-bottom:10px;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
@supports (color:color-mix(in srgb,red 10%,transparent)){.sc-tagcard{--sc-tag-danger:color-mix(in srgb,var(--dsw-alias-state-error-primary) 86%,var(--dsw-alias-label-primary))}}
.sc-tagcard:last-child{margin-bottom:0}.sc-tagcard-open{border-color:var(--dsw-alias-border-l2)}
.sc-tagcard-dot{flex:none;width:10px;height:10px;border-radius:50%;background:var(--tag-c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}
.sc-tagcard-summary-row{display:flex;align-items:center;gap:10px;min-height:68px;box-sizing:border-box;padding:12px 14px}
.sc-tagcard-summary-main{flex:1;min-width:0}
.sc-tagcard-summary-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:14px;font-weight:600;line-height:20px;letter-spacing:-.005em;color:var(--dsw-alias-label-primary)}
.sc-tagcard-summary-meta{display:flex;flex-wrap:wrap;gap:0 4px;margin-top:3px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.sc-tagcard-meta-lock{padding-left:8px;margin-left:2px;border-left:1px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}
.sc-tagcard-edit-btn{flex:none;box-sizing:border-box;height:30px;padding:0 12px;border:1px solid var(--dsw-alias-label-tertiary);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:550;line-height:18px;cursor:pointer}
.sc-tagcard-edit-btn:not([aria-disabled="true"]):hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-secondary)}
.sc-tagcard-edit-btn[aria-disabled="true"]{opacity:.5;cursor:default}
.sc-tagcard-editor{padding:14px}
.sc-tagcard-field-row{display:flex;align-items:center;gap:10px}
.sc-tagcard-label{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.sc-tagcard-field-row .sc-tagcard-label{width:28px}
.sc-tagcard-field-block{display:flex;align-items:flex-start;gap:10px;margin-top:12px}
.sc-tagcard-field-block .sc-tagcard-label{width:28px;padding-top:3px}
.sc-tagcard-input{flex:1;min-width:0;box-sizing:border-box;height:32px;padding:0 10px;font:inherit;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-label-tertiary);border-radius:var(--dsw-radius-md,8px);outline:none}
.sc-tagcard-input::placeholder{color:var(--dsw-alias-label-secondary)}
.sc-tagcard-input:focus{border-color:var(--dsw-alias-state-business-primary)}
.sc-tagcard-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.sc-tagcard-input[readonly]{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-label-tertiary);cursor:default}
.sc-tagcard-input[aria-invalid="true"]{border-color:var(--sc-tag-danger)}
.sc-tagcard-palette{display:grid;grid-template-columns:repeat(8,24px);gap:10px;width:max-content}
.sc-tagcard-swatch{position:relative;box-sizing:border-box;flex:none;width:24px;height:24px;padding:0;border:0;border-radius:50%;background:var(--tag-c);box-shadow:inset 0 0 0 1px rgba(0,0,0,.12);cursor:pointer}
.sc-tagcard-swatch:not(:disabled):hover{transform:scale(1.08)}
.sc-tagcard-swatch-on{box-shadow:0 0 0 2px var(--dsw-alias-bg-base),0 0 0 4px var(--dsw-alias-label-primary),inset 0 0 0 1px rgba(0,0,0,.12)}
.sc-tagcard-swatch:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:4px;z-index:1}
.sc-tagcard-swatch:disabled{opacity:.4;cursor:default}
.sc-tagcard-status{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;line-height:16px;white-space:nowrap;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2)}
.sc-tagcard-error{margin:8px 0 0 38px;font-size:12px;line-height:18px;color:var(--sc-tag-danger)}
.sc-tagcard-editor-meta{margin-top:12px}
.sc-tagcard-actions{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px}
.sc-tagcard-actions-main{display:flex;align-items:center;gap:8px}
.sc-tagcard-confirm-actions{justify-content:flex-end}
.sc-tagcard-btn{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:30px;padding:0 12px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:550;line-height:18px;cursor:pointer;white-space:nowrap}
.sc-tagcard-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
.sc-tagcard-btn-primary:not(:disabled):not([aria-disabled="true"]):hover{background:var(--dsw-alias-button-primary-hover)}
.sc-tagcard-btn-primary:disabled{opacity:.4;cursor:default}
.sc-tagcard-btn-primary[aria-disabled="true"],.sc-tagcard-btn-text[aria-disabled="true"],.sc-tagcard-btn-danger-text[aria-disabled="true"],.sc-tagcard-btn-danger[aria-disabled="true"]{opacity:.5;cursor:default}
.sc-tagcard-btn-text{color:var(--dsw-alias-label-secondary);padding:0 9px}
.sc-tagcard-btn-text:not(:disabled):not([aria-disabled="true"]):hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}
.sc-tagcard-btn-danger-text{padding:0 9px;color:var(--sc-tag-danger)}
.sc-tagcard-btn-danger-text:not(:disabled):not([aria-disabled="true"]):hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
.sc-tagcard-btn-danger{border:1px solid var(--sc-tag-danger);background:transparent;color:var(--sc-tag-danger);font-weight:600}
.sc-tagcard-btn-danger:not([aria-disabled="true"]):hover{background:var(--dsw-alias-interactive-bg-hover-danger)}
.sc-tagcard-edit-btn:focus-visible,.sc-tagcard-btn:focus-visible,.sc-tagcard-input:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.sc-tagcard-confirm .sc-tagcard-btn:focus,.sc-tagcard-guard .sc-tagcard-btn:focus{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.sc-tagcard-confirm{margin-top:12px;padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.sc-tagcard-confirm-title{margin:0 0 3px;font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}
.sc-tagcard-confirm-text{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.sc-tagcard-guard{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.sc-tagcard-guard-text{font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary)}
.sc-tagcard-guard-actions{display:flex;align-items:center;gap:6px;margin-left:auto}
.sc-tagcard-confirm .sc-tagcard-confirm-text{margin-top:0}
@media(max-width:440px){.sc-tagcard-summary-row{padding:12px}.sc-tagcard-editor{padding:12px}.sc-tagcard-confirm,.sc-tagcard-guard{padding:10px}}
.sc-tag-add:focus-visible,.sc-icon-button:focus-visible,.sc-tag-name-input:focus-visible,.sc-swatch:focus-visible,.sc-tag-create-button:focus-visible,.sc-tag-save:focus-visible,.sc-tag-delete:focus-visible,.sc-delete-button:focus-visible,.sc-manager-name:focus-visible,.sc-manage-tags:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
@media(max-width:440px){.sc-manager-head{padding:56px 16px 12px}.sc-manager-fixed{padding:16px 16px 15px}.sc-manager-scroll{padding:10px 16px 18px}.sc-tag-panel{padding:10px}}
.sc-update{display:flex;flex-wrap:wrap;align-items:flex-start;gap:8px 10px;margin:10px 0 0;padding-top:10px;border-top:1px dashed var(--dsw-alias-border-l1)}
.sc-update-button{flex:none;min-height:30px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;line-height:1.4;cursor:pointer}
.sc-update-button:not(:disabled):hover{background:var(--dsw-alias-bg-layer-2)}
.sc-update-button:disabled{opacity:.6;cursor:default}
.sc-update-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.sc-update-result{flex:1 1 220px;min-width:0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.sc-update-label{display:inline-flex;align-items:center;min-height:20px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;line-height:1.4}
.sc-update-current>.sc-update-label,.sc-update-upstream-updated>.sc-update-label,.sc-update-both-changed>.sc-update-label{color:var(--dsw-alias-brand-primary)}
.sc-update-unavailable>.sc-update-label,.sc-update-error>.sc-update-label{color:var(--dsw-alias-state-error-primary)}
.sc-update-note{margin:4px 0 0;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.sc-update-files{list-style:none;margin:6px 0 0;padding:0;max-height:180px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.sc-update-files li{display:flex;align-items:baseline;gap:8px;padding:4px 8px;font-size:12px;line-height:1.45}
.sc-update-files li+li{border-top:1px solid var(--dsw-alias-border-l1)}
.sc-update-change{flex:none;min-width:2.5em;font-size:11px;font-weight:600}
.sc-update-change-added{color:var(--dsw-alias-brand-primary)}
.sc-update-change-removed{color:var(--dsw-alias-state-error-primary)}
.sc-update-change-modified{color:var(--dsw-alias-label-secondary)}
.sc-update-files code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;color:var(--dsw-alias-label-primary);white-space:normal;overflow-wrap:anywhere;min-width:0}
@media(max-width:440px){.sc-update{gap:8px}.sc-update-result{flex-basis:100%}}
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
