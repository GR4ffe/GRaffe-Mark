// ============================================================
// 项目详情页: 计时器 + 热力图 + 笔记
//
// [第三轮修复 2026-10-26] FIX3-IMG-2026-10-26
// 笔记区的图片粘贴与日记区同一问题: 飞书等截图工具的剪贴板里没有
// kind==='file' 的图片项, 只给 text/plain 的【裸 base64】(无 data:image
// 前缀), 旧逻辑收不到文件就放行默认粘贴, 裸串直接进了输入框。
// 这里同样加了"文本本身是不是图"的判断 + 失焦时把已混入的裸串收回成图片。
//
// [第四轮修复 2026-10-26] FIX4-IMG-2026-10-26
// 第三轮只处理"剪贴板文本【只由】图片片段组成"的情形; 但剪贴板文本常不纯净
// (末尾跟着提示词/引号/文件名行, 或连着两张截图), 于是被判成普通文本放行,
// 裸 base64 仍然进了输入框(只是不再卡死)。这里改成: 只要 findImageRuns
// 扫到图片片段就拦下, 图片转图片、其余文字原样保留, 裸串不再有机会落库。
// ============================================================

const ProjectDetailPage = (() => {
  let currentProjectId = null;
  let currentProject   = null;
  let activeSession    = null;     // 当前项目正在跑/暂停的 session
  let currentMode      = 'countdown'; // 当前选中的模式 (countdown | stopwatch)

  // 笔记 (多页)
  let notePages        = [];       // 当前项目的所有笔记页
  let currentPageId    = null;     // 当前正在编辑的页
  let notesDirty       = false;
  let notesSeq         = 0;        // [修复] 每次输入 +1, 用于判定保存期间是否又被改动
  let notesSaveTimer   = null;
  let notesEditing     = true;     // 主编辑器当前是编辑还是预览
  let notesRightEditing = true;    // 右页编辑器状态 (始终编辑态, 没有独立预览 toggle)
  let notesSplitView   = false;    // 是否开启双栏 (持久化到 localStorage)
  let notesFocused     = false;    // 是否专注模式 (不持久化, 退出即失)

  function show() { /* 由 App 控制 */ }

  async function open(projectId) {
    currentProjectId = projectId;
    currentProject = await window.api.projects.get(projectId);
    if (!currentProject) {
      Toast('项目不存在');
      return;
    }
    // 读持久化的笔记偏好 (双栏开关) - 每次开项目都同步一次, 改了立刻生效
    try {
      notesSplitView = localStorage.getItem('graffemark.notesSplitView') === '1';
    } catch (_) {}
    notesFocused = false;  // 专注是 transient 的, 进新项目时强制退出
    // 查这个项目的 active session
    const sessions = await window.api.sessions.listByProject(projectId);
    // listByProject 只返回 completed/stopped, 所以还要看是不是有 running/paused
    // 简单做法: 直接 listActive 然后过滤
    const active = await window.api.sessions.listActive();
    const mine = active.find(s => s.project_id === projectId) || null;

    activeSession = mine;
    if (mine) {
      Timer.startLocal(mine);
    } else {
      Timer.stopLocal();
    }

    renderHeader();
    // 如果有 active session, 锁定到它的模式; 否则用上次选的
    if (mine) {
      currentMode = mine.mode || 'countdown';
    }
    syncModeToggleUI();
    renderTimer();
    renderStats();
    await renderHeatmap();
    await renderRecentSessions();
    await loadAndRenderNotes();

    bindEvents();
    // 初始化 focus / split 视觉 (按当前 state 应用一次)
    applyFocusMode();
    applySplitViewMode();

    // 订阅 Timer 事件
    Timer.onUpdate(handleTimerUpdate);
  }

  function handleTimerUpdate(state) {
    if (!activeSession || state.session?.id !== activeSession.id) return;

    if (state.type === 'complete') {
      // 完成态: 刷新数据 + 重渲染
      onSessionFinished();
      return;
    }
    // 每秒 tick: 更新显示
    renderTimerDisplay(state);
  }

  async function onSessionFinished() {
    Toast('完成！');
    // 短暂闪卡
    const card = document.getElementById('timer-card');
    card.classList.add('complete-flash');
    setTimeout(() => card.classList.remove('complete-flash'), 1500);

    activeSession = null;
    Timer.stopLocal();
    renderTimer();
    renderStats();
    await renderHeatmap();
    await renderRecentSessions();
  }

  // ============ Header ============
  function renderHeader() {
    const titleEl = document.getElementById('project-title');
    titleEl.textContent = currentProject.name;
    titleEl.title = '双击或点 ✎ 可改名';
    document.getElementById('project-desc').textContent = currentProject.description || '';
    document.getElementById('project-color-bar').style.background = currentProject.color || '#2f6feb';
  }

  /**
   * 外部调用 (列表页改了项目后) → 让详情页自己重新拉数据
   */
  async function refresh() {
    if (!currentProjectId) return;
    currentProject = await window.api.projects.get(currentProjectId);
    if (!currentProject) return;
    renderHeader();
    renderStats();
  }

  /**
   * 详情页头部双击改名 (改名后还会让列表页同步刷新)
   */
  function startInlineRename() {
    const titleEl = document.getElementById('project-title');
    if (!titleEl || titleEl.classList.contains('editing')) return;

    const original = currentProject.name || '';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'project-title-edit';
    input.value = original;
    input.maxLength = 80;
    input.spellcheck = false;
    titleEl.classList.add('editing');
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    async function commit() {
      if (finished) return;
      finished = true;
      const next = input.value.trim();
      if (next && next !== original) {
        try {
          await window.api.projects.update({ id: currentProject.id, name: next });
          currentProject.name = next;
          Toast('已重命名');
        } catch (err) {
          Toast('保存失败: ' + (err.message || err));
        }
      }
      renderHeader();
      // 通知列表页也刷一下
      if (typeof ProjectsPage !== 'undefined' && ProjectsPage.invalidate) {
        await ProjectsPage.invalidate();
      }
    }
    function cancel() {
      if (finished) return;
      finished = true;
      renderHeader();
    }
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        input.blur();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        cancel();
      }
    });
    input.addEventListener('blur', commit);
  }

  // ============ Timer 卡片 ============
  function renderTimer() {
    const card = document.getElementById('timer-card');
    card.classList.remove('running', 'paused', 'complete-flash');

    const presetsEl   = document.getElementById('timer-presets');
    const swIdleEl    = document.getElementById('timer-stopwatch-idle');
    const controlsEl  = document.getElementById('timer-controls');
    const modeToggle  = document.getElementById('timer-mode-toggle');

    if (!activeSession) {
      // IDLE 态
      controlsEl.classList.add('hidden');
      modeToggle.classList.remove('hidden');
      if (currentMode === 'stopwatch') {
        presetsEl.classList.add('hidden');
        swIdleEl.classList.remove('hidden');
        // 计时模式初始显示 00:00
        renderTimerDisplay({
          elapsed: 0, planned: 0, remaining: 0, progress: 0, mode: 'stopwatch'
        });
      } else {
        presetsEl.classList.remove('hidden');
        swIdleEl.classList.add('hidden');
        const activePreset = presetsEl.querySelector('.chip.chip-active');
        const min = activePreset ? Number(activePreset.dataset.min) : 25;
        renderTimerDisplay({
          elapsed: 0,
          planned: min * 60,
          remaining: min * 60,
          progress: 0,
          mode: 'countdown'
        });
      }
      card.classList.add('paused'); // 待机感
      return;
    }

    // RUNNING / PAUSED - 模式 toggle 隐藏 (不能中途切换)
    modeToggle.classList.add('hidden');
    presetsEl.classList.add('hidden');
    swIdleEl.classList.add('hidden');
    controlsEl.classList.remove('hidden');
    card.classList.add(activeSession.status === 'running' ? 'running' : 'paused');

    // 暂停/继续按钮显隐
    const pauseBtn = document.getElementById('timer-pause');
    const resumeBtn = document.getElementById('timer-resume');
    if (activeSession.status === 'running') {
      pauseBtn.classList.remove('hidden');
      resumeBtn.classList.add('hidden');
    } else {
      pauseBtn.classList.add('hidden');
      resumeBtn.classList.remove('hidden');
    }

    // 立刻刷新显示 (不靠 Timer tick)
    Timer.refresh();
  }

  function renderTimerDisplay(state) {
    const timeEl = document.getElementById('timer-time');
    const subEl  = document.getElementById('timer-sub');
    const ring   = document.getElementById('ring-fg');
    const circ   = 276.46;

    if (state.mode === 'stopwatch') {
      // 计时: 显示累计时间, 进度环保持空
      timeEl.textContent = formatHMS(state.elapsed);
      if (activeSession && activeSession.status === 'paused') {
        subEl.textContent = '已暂停 · 累计 ' + formatHMS(state.elapsed);
      } else {
        subEl.textContent = '计时中 · ' + formatHMS(state.elapsed);
      }
      ring.style.strokeDashoffset = String(circ); // 满圈空
      return;
    }

    // 倒计时: 显示剩余
    timeEl.textContent = formatHMS(state.remaining);

    if (state.planned <= 0) {
      subEl.textContent = '选择时长开始计时';
      ring.style.strokeDashoffset = String(circ);
      return;
    }
    const elapsedText = formatHMS(state.elapsed);
    const plannedText = formatHMS(state.planned);
    subEl.textContent = `已学 ${elapsedText} / ${plannedText}`;

    // 进度环
    ring.style.strokeDashoffset = String(circ * (1 - state.progress));
  }

  // ============ Stats 卡片 ============
  async function renderStats() {
    const stats = await window.api.projects.stats(currentProjectId);
    const totalSec = await window.api.projects.totalSeconds(currentProjectId);
    const totalMin = Math.floor(totalSec / 60);

    const mini = document.getElementById('project-stats-mini');
    mini.innerHTML = `
      <div class="project-stat">
        <div class="project-stat-value">${formatHumanCN(totalSec)}</div>
        <div class="project-stat-label">累计</div>
      </div>
      <div class="project-stat">
        <div class="project-stat-value">${stats.streak}天</div>
        <div class="project-stat-label">连续</div>
      </div>
    `;

    // 大热力图上方也展示
    const big = document.getElementById('heatmap-stats');
    big.innerHTML = `
      <div class="project-stat">
        <div class="project-stat-value">${formatHumanCN(stats.totalSeconds)}</div>
        <div class="project-stat-label">总学习时长</div>
      </div>
      <div class="project-stat">
        <div class="project-stat-value">${stats.streak} 天</div>
        <div class="project-stat-label">当前连续</div>
      </div>
      <div class="project-stat">
        <div class="project-stat-value">${formatHumanCN(stats.todaySeconds)}</div>
        <div class="project-stat-label">今日</div>
      </div>
      <div class="project-stat">
        <div class="project-stat-value">${formatHumanCN(stats.bestDaySeconds)}</div>
        <div class="project-stat-label">单日最长${stats.bestDay ? ' (' + stats.bestDay + ')' : ''}</div>
      </div>
      <div class="project-stat">
        <div class="project-stat-value">${stats.days} 天</div>
        <div class="project-stat-label">活跃天数</div>
      </div>
    `;
  }

  // ============ 热力图 ============
  async function renderHeatmap() {
    const data = await window.api.sessions.dailyTotals(currentProjectId, {});
    Heatmap.render(
      document.getElementById('heatmap-grid'),
      data,
      {
        todayKey: await window.api.todayKey(),
        monthsContainer: document.getElementById('heatmap-months'),
        rangeLabel: document.getElementById('heatmap-range-label')
      }
    );
  }

  // ============ 最近 session 列表 ============
  async function renderRecentSessions() {
    const list = await window.api.sessions.recentByProject(currentProjectId, 10);
    const container = document.getElementById('recent-sessions-list');
    const counter = document.getElementById('recent-sessions-count');
    container.innerHTML = '';

    if (!list.length) {
      counter.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'muted small';
      empty.style.padding = '8px 0';
      empty.textContent = '还没有记录, 开始一次计时吧。';
      container.appendChild(empty);
      return;
    }

    counter.textContent = `共 ${list.length} 条`;

    for (const s of list) {
      const item = document.createElement('div');
      item.className = 'recent-session';

      const time = document.createElement('div');
      time.className = 'recent-session-time';
      time.textContent = s.start_at.substring(5, 16); // MM-DD HH:MM

      const body = document.createElement('div');
      body.className = 'recent-session-body';

      const meta = document.createElement('div');
      meta.className = 'recent-session-meta';

      const duration = document.createElement('span');
      duration.className = 'recent-session-duration';
      duration.textContent = formatHumanCN(s.actual_seconds || 0);

      const modeTag = document.createElement('span');
      modeTag.className = 'recent-session-mode ' + (s.mode === 'stopwatch' ? 'stopwatch' : '');
      modeTag.textContent = s.mode === 'stopwatch' ? '计时' : '倒计时';

      meta.appendChild(duration);
      meta.appendChild(modeTag);

      body.appendChild(meta);

      // 只有有摘要时才渲染摘要行, 没有就不占空间
      const summaryText = s.summary && s.summary.trim();
      if (summaryText) {
        const summary = document.createElement('div');
        summary.className = 'recent-session-summary';
        summary.textContent = summaryText;
        body.appendChild(summary);
      }

      item.appendChild(time);
      item.appendChild(body);

      // hover hint
      const hint = document.createElement('span');
      hint.className = 'recent-edit-hint';
      hint.textContent = '点击编辑';
      item.appendChild(hint);

      // 点击 → 打开编辑弹窗
      item.addEventListener('click', () => openSessionModal(s));

      container.appendChild(item);
    }
  }

  // ============ 笔记 (多页) ============
  async function loadAndRenderNotes() {
    // 先 flush 当前页的保存, 避免丢失
    await flushNotesSave();

    notePages = await window.api.projectNotes.listByProject(currentProjectId);

    // 没有页 → 自动建一页
    if (!notePages.length) {
      const newPage = await window.api.projectNotes.create({
        project_id: currentProjectId,
        title: '',
        content: ''
      });
      notePages = [newPage];
    }

    currentPageId = notePages[0].id;
    renderNotesTabs();
    renderNotesCurrentPage();
  }

  function renderNotesTabs() {
    const tabsEl = document.getElementById('notes-tabs');
    const counterEl = document.getElementById('notes-pages-count');
    const delBtn = document.getElementById('notes-delete-page-btn');

    tabsEl.innerHTML = '';
    counterEl.textContent = notePages.length > 1 ? `共 ${notePages.length} 页` : '';

    for (const page of notePages) {
      const tab = document.createElement('button');
      tab.className = 'note-tab' + (page.id === currentPageId ? ' active' : '');
      tab.dataset.id = page.id;
      tab.title = page.title || '(无标题)';
      tab.textContent = page.title || '(无标题)';
      tab.addEventListener('click', () => switchToPage(page.id));
      tabsEl.appendChild(tab);
    }

    // 删除按钮: 至少 1 页就可以删 (删完自动新建)
    delBtn.classList.toggle('hidden', !currentPageId);
  }

  async function switchToPage(pageId) {
    if (pageId === currentPageId) return;
    // 先存当前页
    await flushNotesSave();
    currentPageId = pageId;
    renderNotesTabs();
    renderNotesCurrentPage();
  }

  function renderNotesCurrentPage() {
    const page = notePages.find(p => p.id === currentPageId);
    if (!page) {
      // 没有当前页 (可能刚被删完), 清空 UI
      document.getElementById('notes-title').value = '';
      document.getElementById('notes-editor').value = '';
      document.getElementById('notes-editor-right').value = '';
      document.getElementById('notes-preview').innerHTML = '';
      document.getElementById('notes-preview-right').innerHTML = '';
      document.getElementById('notes-meta').textContent = '';
      notesDirty = false;
      updateNotesStatus('');
      applySplitViewMode();
      autoGrowEditor(document.getElementById('notes-editor'));
      autoGrowEditor(document.getElementById('notes-editor-right'));
      updateNotesWordCount();
      return;
    }

    document.getElementById('notes-title').value = page.title || '';
    document.getElementById('notes-editor').value = page.content || '';
    document.getElementById('notes-editor-right').value = page.right_content || '';
    const leftMd  = Markdown.render(page.content || '');
    const rightMd = Markdown.render(page.right_content || '');
    document.getElementById('notes-preview').innerHTML = leftMd;
    document.getElementById('notes-preview-right').innerHTML = rightMd;

    // 元信息
    const meta = document.getElementById('notes-meta');
    const created = (page.created_at || '').substring(0, 16);
    const updated = (page.updated_at || '').substring(0, 16);
    const parts = [];
    if (created) parts.push(`创建: ${created}`);
    if (updated) parts.push(`最后修改: ${updated}`);
    meta.textContent = parts.join(' · ');

    // 应用双栏 / 专注态 (render 后, 高度要重算一次)
    applySplitViewMode();
    autoGrowEditor(document.getElementById('notes-editor'));
    autoGrowEditor(document.getElementById('notes-editor-right'));
    updateNotesWordCount();

    notesDirty = false;
    updateNotesStatus('已加载');
  }

  function updateNotesStatus(text) {
    document.getElementById('notes-status').textContent = text;
  }

  /**
   * 立即保存 (清除防抖, 强制写一次)
   *
   * [修复 2026-10-26] 与日记同一类问题: doSaveNotes 在 await IPC 期间
   * 若用户继续输入, 那一轮的 notesDirty 会被旧保存抹掉, 尾巴丢掉。
   * 现在靠 notesSeq 版本号判定, flush 时循环补存直到干净。
   */
  async function flushNotesSave() {
    if (!currentPageId) return;
    if (notesSaveTimer) {
      clearTimeout(notesSaveTimer);
      notesSaveTimer = null;
    }
    for (let i = 0; i < 3 && notesDirty; i++) {
      await doSaveNotes();
    }
  }

  async function doSaveNotes() {
    if (!currentPageId) return;
    const pageId = currentPageId;
    const seqAtStart = notesSeq;
    // 编辑器 DOM 可能已随详情页卸载, 此时无处取值, 直接放弃本轮 (并清 dirty,
    // 否则会陷入"每 2 秒重试一次、永远失败"的死循环)
    const $title  = document.getElementById('notes-title');
    const $left   = document.getElementById('notes-editor');
    const $right  = document.getElementById('notes-editor-right');
    if (!$title || !$left || !$right) { notesDirty = false; return; }

    let row;
    try {
      row = await window.api.projectNotes.update({
        id: pageId,
        title: $title.value,
        content: $left.value,
        right_content: $right.value
      });
    } catch (err) {
      // 存失败: 保持 dirty 并排下一次重试, 别让用户以为已保存
      console.error('[notes] save failed:', err);
      notesDirty = true;
      updateNotesStatus('保存失败, 稍后重试…');
      if (!notesSaveTimer) notesSaveTimer = setTimeout(doSaveNotes, 2000);
      return;
    }

    if (row) {
      // 更新本地缓存 (用保存开始时的 pageId, 避免期间切页写错对象)
      const page = notePages.find(p => p.id === pageId);
      if (page) {
        page.title = row.title;
        page.content = row.content;
        page.right_content = row.right_content;
        page.updated_at = row.updated_at;
      }
      // 期间没切页才去刷 DOM, 否则会把别的页内容画到当前页上
      if (currentPageId === pageId) {
        const pv  = document.getElementById('notes-preview');
        const pvr = document.getElementById('notes-preview-right');
        if (pv)  pv.innerHTML  = Markdown.render(row.content || '');
        if (pvr) pvr.innerHTML = Markdown.render(row.right_content || '');
        // 更新 meta
        const updated = (row.updated_at || '').substring(0, 16);
        const meta = document.getElementById('notes-meta');
        const cur = (meta && meta.textContent) || '';
        if (cur.includes('最后修改')) {
          meta.textContent = cur.replace(/最后修改:.*?( ·|$)/, `最后修改: ${updated}$1`);
        }
        // 更新 tab 标题 (用户改了标题 tab 也要跟着变)
        renderNotesTabs();
      }
    }

    if (notesSeq === seqAtStart) {
      notesDirty = false;
      if (currentPageId === pageId) updateNotesStatus('已保存 · ' + new Date().toLocaleTimeString());
    } else if (currentPageId === pageId) {
      // 期间又改过: 保持 dirty, 立刻排下一次
      notesDirty = true;
      scheduleNotesSave();
    }
  }

  function scheduleNotesSave() {
    if (!currentPageId) return;
    notesSeq++;                       // 标记"又改了一次"
    notesDirty = true;
    updateNotesStatus('编辑中…');
    if (notesSaveTimer) clearTimeout(notesSaveTimer);
    notesSaveTimer = setTimeout(() => { notesSaveTimer = null; doSaveNotes(); }, 800);
  }

  // [性能修复 2026-10-26] 笔记里一旦内嵌图片, 每次按键都整篇重解析
  // (几 MB 的 base64) 会明显掉帧。改为停顿 180ms 再刷新预览。
  let previewTimer = null;
  function schedulePreviewRefresh() {
    if (previewTimer) clearTimeout(previewTimer);
    previewTimer = setTimeout(() => {
      previewTimer = null;
      const pane = document.getElementById('notes-pane');
      if (!pane || !pane.classList.contains('previewing')) return;  // 已切回编辑态就别白算
      const ta = document.getElementById('notes-editor');
      const el = document.getElementById('notes-preview');
      if (ta && el) el.innerHTML = Markdown.render(ta.value);
    }, 180);
  }

  // ============================================================
  // 笔记增强功能: auto-grow / 字数 / 双栏 / 专注 / 图片粘贴
  // ============================================================

  /** textarea 内容多了自动长高 (max-height 由 CSS 限到 70vh, 专注模式靠 flex:1 撑满) */
  function autoGrowEditor(ta) {
    if (!ta) return;
    // 专注模式下 .notes-editor 用 flex:1 撑满可视区, 不需要 auto-grow
    if (notesFocused) return;
    ta.style.height = 'auto';
    // +2 留 1px border, 防某些字体最后一像素被截
    ta.style.height = (ta.scrollHeight + 2) + 'px';
  }

  /** 字数: 中文按字符, 英文/数字按"组"算字数 (跟常见编辑器口径一致) */
  function countUnits(s) {
    if (!s) return 0;
    let n = 0;
    const cn = s.match(/[\u4e00-\u9fff]/g);  if (cn) n += cn.length;
    const en = s.match(/[a-zA-Z]+/g);        if (en) n += en.length;
    const dg = s.match(/\d+/g);               if (dg) n += dg.length;
    return n;
  }

  /** 更新右上角的字数 chip */
  function updateNotesWordCount() {
    const left  = document.getElementById('notes-editor').value;
    const right = document.getElementById('notes-editor-right').value;
    const el    = document.getElementById('notes-word-count');
    if (!el) return;
    const lc = countUnits(left);
    const rc = countUnits(right);
    if (notesSplitView) {
      el.textContent = rc > 0 ? `左 ${lc} · 右 ${rc} 字` : `${lc} 字`;
    } else {
      el.textContent = `${lc} 字`;
    }
  }

  /** 应用双栏样式 (含 button active 态 + right panel 显隐 + prefs 持久化) */
  function applySplitViewMode() {
    const pane       = document.getElementById('notes-pane');
    const rightPane  = document.getElementById('notes-right-pane');
    const btn        = document.getElementById('notes-split-toggle');
    if (!pane || !btn) return;

    pane.classList.toggle('notes-pane-single', !notesSplitView);
    pane.classList.toggle('notes-pane-split',  notesSplitView);
    if (notesSplitView) {
      rightPane.classList.remove('hidden');
      btn.classList.add('active');
      btn.textContent = '双栏 ✓';
    } else {
      rightPane.classList.add('hidden');
      btn.classList.remove('active');
      btn.textContent = '双栏';
    }
  }

  function toggleSplitView() {
    notesSplitView = !notesSplitView;
    try { localStorage.setItem('graffemark.notesSplitView', notesSplitView ? '1' : '0'); } catch (_) {}
    applySplitViewMode();
    if (notesSplitView) {
      // 切到双栏时, 立刻渲染右页已加载的内容 + 算字数
      updateNotesWordCount();
      autoGrowEditor(document.getElementById('notes-editor-right'));
      // 给用户提示
      Toast(`已开启双栏, 右页可作为"随手记 / 引文 / 待验证"分栏`);
    } else {
      updateNotesWordCount();
      Toast('已关闭双栏');
    }
  }

  /** 专注模式 (整块全屏, Esc 退出) */
  function applyFocusMode() {
    const wrap = document.getElementById('notes-container');
    const btn  = document.getElementById('notes-focus-toggle');
    const exit = document.getElementById('notes-exit-focus-btn');
    if (!wrap) return;
    wrap.classList.toggle('focused', notesFocused);
    if (btn) {
      btn.classList.toggle('active', notesFocused);
      btn.textContent = notesFocused ? '专注 ✓' : '专注';
    }
    if (exit) {
      exit.classList.toggle('hidden', !notesFocused);
    }
    // 进出专注都要重算高度 (因为 max-height 变了)
    setTimeout(() => {
      autoGrowEditor(document.getElementById('notes-editor'));
      autoGrowEditor(document.getElementById('notes-editor-right'));
    }, 220);  // 等动画完
  }
  function toggleFocusMode() {
    notesFocused = !notesFocused;
    applyFocusMode();
    if (notesFocused) {
      // 进去时聚焦到左栏 (主编辑)
      const ta = document.getElementById('notes-editor');
      if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    }
  }
  function exitFocusMode() {
    if (!notesFocused) return;
    notesFocused = false;
    applyFocusMode();
  }

  /** 把图片读成 Base64 dataURL, 并按 markdown 语法插到光标位置 */
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload  = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /**
   * [第三轮修复] 清道夫: 把已经躺在笔记输入框里的裸 base64 收回成图片。
   * 与 editor.js 里同名逻辑一致 —— 能解码就还原成 ![图片](dataUrl),
   * 解不出来就折成一句短提示, 不让几百 KB 乱码留在正文里反复参与排版。
   */
  let notesScrubbing = false;

  async function scrubNotesBareBase64(ta) {
    if (!ta || notesScrubbing) return;
    const val = ta.value;
    if (!val || val.length < 260) return;
    if (val.indexOf('iVBORw0KGgo') < 0 && val.indexOf('/9j/') < 0 &&
        val.indexOf('R0lGOD') < 0 && val.indexOf('UklGR') < 0) return;

    // 共享的行级扫描, 不用含 \s 的通配正则 —— \s 会跨行吞掉后续正文
    const hits = ImageUtil.findImageRuns(val);
    if (!hits.length) return;

    notesScrubbing = true;
    let fixed = 0, lost = 0;
    let next = val;
    try {
      for (let i = hits.length - 1; i >= 0; i--) {
        const h = hits[i];
        const got = ImageUtil.fromPastedText(h.raw);
        if (got && got.file) {
          try {
            const r = await ImageUtil.prepare(got.file);
            next = next.slice(0, h.start) +
                   '\n![' + safeAltName('图片') + '](' + r.dataUrl + ')\n' +
                   next.slice(h.end);
            fixed++;
            continue;
          } catch (err) {
            console.warn('[notes] scrub prepare failed:', err);
          }
        }
        next = next.slice(0, h.start) + '［图片数据未能解析，已折叠］' + next.slice(h.end);
        lost++;
      }
      if (next !== val) {
        ta.value = next;
        scheduleNotesSave();
        autoGrowEditor(ta);
        updateNotesWordCount();
      }
    } finally {
      notesScrubbing = false;
    }
    if (fixed || lost) {
      Toast(
        fixed && !lost ? `已把 ${fixed} 处图片乱码还原成图片` :
        (!fixed && lost ? `已折叠 ${lost} 处无法解析的图片数据` :
         `已还原 ${fixed} 张图片，折叠 ${lost} 处乱码`),
        3000
      );
    }
  }

  /** 清洗 alt 文本, 去掉会破坏 ![alt](src) 语法的字符 */
  function safeAltName(name) {
    const s = String(name || '')
      .replace(/[[\]()]/g, '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim();
    return s || 'image';
  }

  /**
   * 从 DataTransfer 收集图片文件
   * [修复] 原代码用 for...of 遍历 clipboardData.items。DataTransferItemList
   * 在 WHATWG IDL 中只声明了索引 getter (getter DataTransferItem (unsigned long index)),
   * 并没有 iterable 声明, 依赖引擎私有 Symbol.iterator 不可靠。
   * 改为下标遍历 + dataTransfer.files 兜底。
   */
  function collectImageFiles(dt) {
    const out = [];
    if (!dt) return out;

    const items = dt.items;
    if (items) {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it) continue;
        if (it.kind === 'file' && it.type && it.type.indexOf('image/') === 0) {
          const f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    }

    if (!out.length && dt.files) {
      for (let i = 0; i < dt.files.length; i++) {
        const f = dt.files[i];
        if (f && f.type && f.type.indexOf('image/') === 0) out.push(f);
      }
    }
    return out;
  }

  /** 给某个 textarea 装图片粘贴 / 拖拽 / 点击 input 选择 */
  function bindNotesImageHandlers(ta, hiddenInput) {
    if (!ta) return;
    // 粘贴
    // [第三轮修复] 与日记同一问题: 飞书等截图工具的剪贴板没有
    // kind==='file' 项, 只有 text/plain 的裸 base64 (无 data:image 前缀)。
    // 旧逻辑收不到文件就 return, 放行默认粘贴 -> 裸 base64 进了输入框。
    ta.addEventListener('paste', async (ev) => {
      if (!ev.clipboardData) return;

      const files = collectImageFiles(ev.clipboardData);
      if (files.length) {
        ev.preventDefault();
        for (const f of files) await insertImageIntoNotes(ta, f);
        return;
      }

      const txt = ev.clipboardData.getData('text/plain') || '';
      if (!txt) return;

      // [第四轮修复] 先试"整段就是一张图"
      const got = ImageUtil.fromPastedText(txt);
      if (got) {
        ev.preventDefault();
        if (got.error) { Toast(got.error, 3200); return; }
        await insertImageIntoNotes(ta, got.file);
        return;
      }

      // [第四轮修复] 剪贴板文本不纯净(末尾带提示词/引号/文件名, 或多图相连)时:
      // 只要扫到图片片段就拦下, 图片转图、其余文字保留,
      // 避免裸 base64 落进输入框后只能靠失焦自愈(自愈失败会折叠掉图片)。
      const runs = ImageUtil.findImageRuns(txt);
      if (!runs.length) return;

      ev.preventDefault();
      await insertMixedImageTextIntoNotes(ta, txt, runs);
    });
    // 兜底: 已经躺进输入框的裸 base64, 失焦时收回成图片
    ta.addEventListener('blur', () => scrubNotesBareBase64(ta));
    // 拖拽
    ta.addEventListener('dragover', (ev) => {
      const dt = ev.dataTransfer;
      if (dt && dt.types && Array.prototype.indexOf.call(dt.types, 'Files') !== -1) {
        ev.preventDefault();
        dt.dropEffect = 'copy';
      }
    });
    ta.addEventListener('drop', async (ev) => {
      const files = collectImageFiles(ev.dataTransfer);
      if (!files.length) return;
      ev.preventDefault();
      for (const f of files) await insertImageIntoNotes(ta, f);
    });
    // 双击空编辑器 -> 打开文件选择
    ta.addEventListener('dblclick', () => {
      if (ta.value.trim() === '' && hiddenInput) {
        hiddenInput.click();
      }
    });
  }

  /**
   * [第四轮修复] "一段正文 + 内嵌裸 base64 图片"的粘贴一次性落进笔记框:
   * 图片转成正常图片(走压缩), 片段外文字原样保留, 裸 base64 绝不进 textarea。
   */
  async function insertMixedImageTextIntoNotes(ta, txt, runs) {
    let out = '';
    let cur = 0;
    let okCount = 0, failCount = 0;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      out += txt.slice(cur, r.start);
      cur = r.end;
      const got = ImageUtil.fromPastedText(r.raw);
      if (got && got.file) {
        try {
          const pr = await ImageUtil.prepare(got.file);
          out += '\n![' + safeAltName('图片' + (i + 1)) + '](' + pr.dataUrl + ')\n';
          okCount++;
          continue;
        } catch (err) {
          console.warn('[notes] mixed image prepare failed:', err);
        }
      }
      out += '\n［图片数据未能解析，已折叠。请删除后重新粘贴］\n';
      failCount++;
    }
    out += txt.slice(cur);

    const start = ta.selectionStart, end = ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + out + ta.value.slice(end);
    const newPos = start + out.length;
    ta.focus();
    ta.setSelectionRange(newPos, newPos);
    scheduleNotesSave();
    autoGrowEditor(ta);
    updateNotesWordCount();

    if (okCount && !failCount) Toast(`已插入 ${okCount} 张图片`);
    else if (!okCount && failCount) Toast(`有 ${failCount} 处图片无法解析，已折叠占位`, 3200);
    else if (okCount && failCount) Toast(`已插入 ${okCount} 张图片，${failCount} 处无法解析已折叠`, 3200);
  }

  async function insertImageIntoNotes(ta, file) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) {
      Toast('请选择图片文件');
      return;
    }
    try {
      // [修复] 与日记共用同一套压缩策略。目标不是"小一点", 而是压到
      // ~100KB —— textarea 里一个百万字符、没有断行机会的 base64 单词
      // 会把 Chromium 排版线程卡死, 表现为"一堆字符 + 界面动不了"。
      const r = await ImageUtil.prepare(file);
      const md = `\n![${safeAltName(file.name)}](${r.dataUrl})\n`;
      const start = ta.selectionStart, end = ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + md + ta.value.slice(end);
      const newPos = start + md.length;
      ta.focus();
      ta.setSelectionRange(newPos, newPos);
      scheduleNotesSave();
      autoGrowEditor(ta);
      updateNotesWordCount();
      if (r.oversize) {
        Toast(`图片已尽量压缩 (${ImageUtil.humanSize(r.fromBytes)} → ${ImageUtil.humanSize(r.toBytes)}), 仍偏大, 编辑时可能略有卡顿`);
      } else {
        Toast(r.compressed
          ? `已插入图片 (压缩 ${ImageUtil.humanSize(r.fromBytes)} → ${ImageUtil.humanSize(r.toBytes)})`
          : '已插入图片');
      }
    } catch (err) {
      console.error('[notes] image insert failed:', err);
      Toast(err && err.message ? err.message : '图片读取失败');
    }
  }

  async function createNewNotePage() {
    await flushNotesSave();
    const newPage = await window.api.projectNotes.create({
      project_id: currentProjectId,
      title: '',
      content: ''
    });
    notePages.push(newPage);
    currentPageId = newPage.id;
    renderNotesTabs();
    renderNotesCurrentPage();
    // 聚焦到标题输入, 提示用户输入
    document.getElementById('notes-title').focus();
    Toast('已新建一页');
  }

  async function deleteCurrentPage() {
    if (!currentPageId) return;
    const page = notePages.find(p => p.id === currentPageId);
    const title = page?.title || '(无标题)';
    if (!confirm(`删除这一页 "${title}"?\n\n此操作不可撤销。`)) return;

    // 阻止保存 (避免删完又写回去)
    if (notesSaveTimer) {
      clearTimeout(notesSaveTimer);
      notesSaveTimer = null;
    }
    notesDirty = false;

    await window.api.projectNotes.remove({ id: currentPageId });
    notePages = notePages.filter(p => p.id !== currentPageId);

    // 如果删空了, 自动建一页
    if (!notePages.length) {
      const newPage = await window.api.projectNotes.create({
        project_id: currentProjectId,
        title: '',
        content: ''
      });
      notePages = [newPage];
    }

    currentPageId = notePages[0].id;
    renderNotesTabs();
    renderNotesCurrentPage();
    Toast('已删除');
  }

  // ============ 事件绑定 ============
  let eventsBound = false;
  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    // 项目标题 → 双击改名
    const titleEl = document.getElementById('project-title');
    if (titleEl) {
      titleEl.addEventListener('dblclick', startInlineRename);
    }

    // 时长预设
    document.querySelectorAll('#timer-presets .chip').forEach(chip => {
      chip.addEventListener('click', () => {
        document.querySelectorAll('#timer-presets .chip').forEach(c => c.classList.remove('chip-active'));
        chip.classList.add('chip-active');
        document.getElementById('timer-custom').value = '';
        renderTimerDisplay({
          remaining: Number(chip.dataset.min) * 60,
          planned: Number(chip.dataset.min) * 60,
          elapsed: 0
        });
      });
    });

    // 自定义时长输入
    document.getElementById('timer-custom').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      if (v > 0) {
        document.querySelectorAll('#timer-presets .chip').forEach(c => c.classList.remove('chip-active'));
        renderTimerDisplay({ remaining: v * 60, planned: v * 60, elapsed: 0 });
      }
    });

    // 开始 (倒计时)
    document.getElementById('timer-start').addEventListener('click', startTimer);
    // 开始 (计时)
    document.getElementById('timer-start-sw').addEventListener('click', startTimer);

    // 模式切换
    document.querySelectorAll('#timer-mode-toggle .mode-chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (activeSession) return; // 跑着的时候不能切
        currentMode = chip.dataset.mode;
        syncModeToggleUI();
        renderTimer();
      });
    });

    // 暂停 / 继续 / 停止
    document.getElementById('timer-pause').addEventListener('click', pauseTimer);
    document.getElementById('timer-resume').addEventListener('click', resumeTimer);
    document.getElementById('timer-stop').addEventListener('click', stopTimer);

    // 笔记: 新建页 / 删除当前页
    document.getElementById('notes-new-page-btn').addEventListener('click', createNewNotePage);
    document.getElementById('notes-delete-page-btn').addEventListener('click', deleteCurrentPage);

    // 笔记标题输入 -> 也触发保存
    document.getElementById('notes-title').addEventListener('input', scheduleNotesSave);

    // 工具栏: 编辑/预览切换
    document.getElementById('notes-toggle').addEventListener('click', () => {
      notesEditing = !notesEditing;
      const pane    = document.getElementById('notes-pane');
      const editor  = document.getElementById('notes-editor');
      if (pane) pane.classList.toggle('previewing', !notesEditing);
      // 切换后, 重新触发一次 preview 内容渲染 (右页也一起)
      // [修复] 切到预览时先 flush 一次待执行的防抖预览, 避免看到旧内容
      if (!notesEditing) {
        if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; }
        document.getElementById('notes-preview').innerHTML = Markdown.render(editor.value);
        document.getElementById('notes-preview-right').innerHTML = Markdown.render(document.getElementById('notes-editor-right').value);
      }
    });

    // 工具栏: 双栏切换
    document.getElementById('notes-split-toggle').addEventListener('click', toggleSplitView);

    // 工具栏: 专注切换
    document.getElementById('notes-focus-toggle').addEventListener('click', toggleFocusMode);

    // header 上的"退出专注"按钮 (专注模式下才看得到)
    const exitBtn = document.getElementById('notes-exit-focus-btn');
    if (exitBtn) exitBtn.addEventListener('click', exitFocusMode);

    // 全局 Esc -> 退出专注 (只有专注开启时拦截)
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && notesFocused) {
        ev.preventDefault();
        exitFocusMode();
      }
    });

    // 笔记主编辑器: 输入 -> 自动保存 + 自动长高 + 字数 + (preview 实时刷新)
    const editorMain = document.getElementById('notes-editor');
    editorMain.addEventListener('input', () => {
      scheduleNotesSave();
      autoGrowEditor(editorMain);
      updateNotesWordCount();
      // 预览态开着的话, 也更新预览
      if (!notesEditing) schedulePreviewRefresh();
    });
    editorMain.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        flushNotesSave();
      }
      if (e.key === 'Tab' && !e.shiftKey && notesSplitView) {
        // 双栏下 Tab 从左页跳到右页
        e.preventDefault();
        const right = document.getElementById('notes-editor-right');
        if (right) {
          right.focus();
          const end = right.value.length;
          right.setSelectionRange(end, end);
        }
      }
    });

    // 右页编辑器: 同样的输入/保存/自动长高/字数
    const editorRight = document.getElementById('notes-editor-right');
    editorRight.addEventListener('input', () => {
      scheduleNotesSave();
      autoGrowEditor(editorRight);
      updateNotesWordCount();
    });
    editorRight.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        flushNotesSave();
      }
      if (e.key === 'Tab' && e.shiftKey) {
        // 双栏下 Shift+Tab 从右页跳回左页
        e.preventDefault();
        editorMain.focus();
        const end = editorMain.value.length;
        editorMain.setSelectionRange(end, end);
      }
    });

    // 图片粘贴 / 拖拽 (两侧都装上, 共享 #notes-image-input 作为点选入口)
    const imageInput = document.getElementById('notes-image-input');
    bindNotesImageHandlers(editorMain,  imageInput);
    bindNotesImageHandlers(editorRight, imageInput);
    if (imageInput) {
      imageInput.addEventListener('change', async (ev) => {
        const f = ev.target.files && ev.target.files[0];
        if (f) {
          // 优先插到当前有焦点的那个编辑器 (都没焦点就插主编辑器)
          const target = document.activeElement === editorRight ? editorRight : editorMain;
          await insertImageIntoNotes(target, f);
        }
        ev.target.value = '';
      });
    }

    // 编辑项目信息
    document.getElementById('project-edit-btn').addEventListener('click', () => openProjectEditor(currentProject));

    // 手动添加时间
    document.getElementById('session-add-btn').addEventListener('click', () => openSessionModal(null));

    // Ctrl+S 保存笔记
    document.getElementById('notes-editor').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        flushNotesSave();
      }
    });
  }

  async function startTimer() {
    // 检查是否已有 active (其他项目的也算, UI 提示)
    const allActive = await window.api.sessions.listActive();
    const otherActive = allActive.find(s => s.project_id !== currentProjectId);
    if (otherActive) {
      // 允许开始 (用户要的就是"可同时跑"), 但弹个小提示
      Toast(`提示：${otherActive.project_id === currentProjectId ? '' : '其他项目也在计时中'}`);
    }

    let minutes = 0;
    if (currentMode === 'countdown') {
      const custom = Number(document.getElementById('timer-custom').value);
      if (custom > 0) {
        minutes = custom;
      } else {
        const activePreset = document.querySelector('#timer-presets .chip.chip-active');
        minutes = activePreset ? Number(activePreset.dataset.min) : 25;
      }
    }
    // 计时模式 minutes = 0

    // 如果当前项目已经有 paused, 直接 resume
    if (activeSession && activeSession.status === 'paused') {
      await resumeTimer();
      return;
    }

    const s = await window.api.sessions.start({
      project_id: currentProjectId,
      planned_minutes: minutes,
      mode: currentMode
    });
    activeSession = s;
    Timer.startLocal(s);
    renderTimer();
    renderOtherSessionsBanner();
  }

  function syncModeToggleUI() {
    document.querySelectorAll('#timer-mode-toggle .mode-chip').forEach(chip => {
      chip.classList.toggle('chip-active', chip.dataset.mode === currentMode);
    });
  }

  async function pauseTimer() {
    if (!activeSession) return;
    const s = await window.api.sessions.pause(activeSession.id);
    activeSession = s;
    Timer.refresh();
    renderTimer();
    renderOtherSessionsBanner();
  }

  async function resumeTimer() {
    if (!activeSession) return;
    const s = await window.api.sessions.resume(activeSession.id);
    activeSession = s;
    Timer.refresh();
    renderTimer();
    renderOtherSessionsBanner();
  }

  async function stopTimer() {
    if (!activeSession) return;
    const isSW = Timer.isStopwatch();
    const elapsed = Timer.currentSeconds();
    const desc = isSW
      ? `本次时长 ${formatHumanCN(elapsed)}, 写一句这次学了啥吧 (可空)。`
      : `已计时 ${formatHumanCN(elapsed)}, 停止后会按实际时长累计。`;

    Modal.open({
      title: isSW ? '记录这次学习' : '停止当前计时？',
      desc,
      defaultComment: '',
      onOk: async (summary) => {
        const s = await window.api.sessions.stop(activeSession.id, summary);
        activeSession = null;
        Timer.stopLocal();
        renderTimer();
        renderStats();
        await renderHeatmap();
        await renderRecentSessions();
        renderOtherSessionsBanner();
        Toast(isSW ? (summary.trim() ? '已记录' : '已停止') : '已停止');
      }
    });
    // 改 placeholder 提示用户
    document.getElementById('modal-comment').placeholder = isSW
      ? '这次学了啥? 踩过的坑? 下一步? (可空)'
      : '写一句心得 (选填)…';
  }

  async function renderOtherSessionsBanner() {
    const banner = document.getElementById('other-sessions');
    const text = document.getElementById('other-sessions-text');
    const allActive = await window.api.sessions.listActive();
    const others = allActive.filter(s => s.project_id !== currentProjectId);

    if (others.length === 0) {
      banner.classList.add('hidden');
      return;
    }

    const names = [];
    for (const s of others) {
      const p = await window.api.projects.get(s.project_id);
      if (!p) continue;
      const elapsed = TimerForSession(s).elapsed;
      const remaining = s.mode === 'stopwatch'
        ? `已 ${formatHMS(elapsed)}`
        : `剩 ${formatHMS(s.planned_minutes * 60 - elapsed)}`;
      names.push(`${p.name} (${remaining})`);
    }
    text.textContent = `还有 ${others.length} 个项目在跑: ${names.join('、')}`;
    banner.classList.remove('hidden');
  }

  // 工具: 算别的 session 的"剩余时间"
  function TimerForSession(s) {
    if (s.status === 'paused') return { elapsed: s.accumulated_seconds };
    if (s.status === 'running') {
      const start = Timer.parseLocalDt(s.start_at);
      return { elapsed: s.accumulated_seconds + Math.floor((Date.now() - start) / 1000) };
    }
    return { elapsed: s.actual_seconds || 0 };
  }

  // ============ 编辑项目信息 (名称 / 描述 / 目标 / 颜色) ============
  /**
   * @param {Object} p   - 要编辑的项目 (通常是 currentProject, 但列表页传进来的也能用)
   * @param {Function} onSaved - (newProject) => void, 保存后回调; 默认刷新列表 + 重绘自己
   */
  function openProjectEditor(p, onSaved) {
    const name = p.name || '';
    const desc = p.description || '';
    const target = p.target_minutes || '';
    const color = p.color || '#2f6feb';
    const colorPresets = ['#2f6feb', '#e78a30', '#38a169', '#9b51e0', '#d65555', '#319795', '#1e3a5f', '#c8a050'];

    const html = `
      <div class="project-editor">
        <label class="modal-label">名称</label>
        <input type="text" id="pe-name" class="modal-input" maxlength="80" />
        <label class="modal-label">描述 (可选)</label>
        <input type="text" id="pe-desc" class="modal-input" maxlength="120" placeholder="一句话说明这项目是干啥的" />
        <label class="modal-label">目标时长 (分钟, 可空)</label>
        <input type="number" id="pe-target" class="modal-input" min="0" step="5" placeholder="例: 300 (5 小时)" />
        <label class="modal-label">颜色</label>
        <div class="pe-colors" id="pe-colors"></div>
      </div>
    `;

    Modal.open({
      title: '编辑项目',
      desc: '',
      bodyHtml: html,
      confirmText: '保存',
      cancelText: '取消',
      onMount: (root) => {
        root.querySelector('#pe-name').value = name;
        root.querySelector('#pe-desc').value = desc;
        root.querySelector('#pe-target').value = target;

        const colorsEl = root.querySelector('#pe-colors');
        colorsEl.innerHTML = colorPresets.map(c =>
          `<button type="button" class="pe-color-dot ${c === color ? 'active' : ''}" data-c="${c}" style="background:${c}" aria-label="${c}"></button>`
        ).join('');
        colorsEl.addEventListener('click', (ev) => {
          const btn = ev.target.closest('.pe-color-dot');
          if (!btn) return;
          colorsEl.querySelectorAll('.pe-color-dot').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
        });

        // 回车直接保存 (最后一个 input 后回车也算)
        root.querySelectorAll('input').forEach(inp => {
          inp.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              root.querySelector('.modal-ok')?.click();
            }
          });
        });
      },
      onOk: async (root) => {
        const nameEl   = root.querySelector('#pe-name');
        const descEl   = root.querySelector('#pe-desc');
        const targetEl = root.querySelector('#pe-target');
        const activeColor = root.querySelector('.pe-color-dot.active')?.dataset.c || color;

        const newName = nameEl.value.trim() || name || '未命名项目';
        if (!newName) {
          nameEl.focus();
          return false;
        }
        const newDesc = descEl.value.trim();
        const tRaw = targetEl.value.trim();
        const newTarget = tRaw ? Math.max(0, Math.floor(Number(tRaw))) : null;

        try {
          const updated = await window.api.projects.update({
            id: p.id,
            name: newName,
            description: newDesc,
            target_minutes: newTarget,
            color: activeColor
          });
          Toast('已保存');
          // 默认行为: 列表页刷新 + 详情页 (如果正显示这个项目) 同步
          if (typeof ProjectsPage !== 'undefined' && ProjectsPage.invalidate) {
            await ProjectsPage.invalidate();
          }
          if (updated && currentProjectId === updated.id) {
            currentProject = updated;
            renderHeader();
            renderStats();
          }
          if (onSaved) await onSaved(updated);
          return true;
        } catch (err) {
          Toast('保存失败: ' + (err.message || err));
          return false;
        }
      }
    });
  }

  // ============ Session 编辑/添加 弹窗 ============
  let sessionModalEditing = null;   // 当前正在编辑的 session id, null = 新增

  function openSessionModal(session) {
    sessionModalEditing = session ? session.id : null;
    const $modal = document.getElementById('session-modal');
    const $title = document.getElementById('session-modal-title');
    const $delete = document.getElementById('session-modal-delete');

    if (session) {
      // 编辑模式
      $title.textContent = '编辑记录';
      $delete.classList.remove('hidden');
      // 拆分 start_at ('YYYY-MM-DD HH:MM:SS') → 日期 + 时间
      const parts = (session.start_at || '').split(' ');
      const date = parts[0] || '';
      const time = (parts[1] || '00:00:00').substring(0, 5);
      document.getElementById('session-modal-date').value = date;
      document.getElementById('session-modal-time').value = time;
      const secs = session.actual_seconds || 0;
      document.getElementById('session-modal-hours').value = Math.floor(secs / 3600);
      document.getElementById('session-modal-minutes').value = Math.floor((secs % 3600) / 60);
      syncSessionModalMode(session.mode || 'stopwatch');
      document.getElementById('session-modal-summary').value = session.summary || '';
    } else {
      // 新增模式
      $title.textContent = '手动添加时间';
      $delete.classList.add('hidden');
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
      document.getElementById('session-modal-date').value = date;
      document.getElementById('session-modal-time').value = time;
      document.getElementById('session-modal-hours').value = 0;
      document.getElementById('session-modal-minutes').value = 0;
      syncSessionModalMode('stopwatch');
      document.getElementById('session-modal-summary').value = '';
    }

    bindSessionModalEvents();
    $modal.classList.remove('hidden');
  }

  function syncSessionModalMode(mode) {
    document.querySelectorAll('#session-modal-mode .mode-chip').forEach(chip => {
      chip.classList.toggle('chip-active', chip.dataset.mode === mode);
    });
  }

  function closeSessionModal() {
    document.getElementById('session-modal').classList.add('hidden');
    sessionModalEditing = null;
  }

  let sessionModalEventsBound = false;
  function bindSessionModalEvents() {
    if (sessionModalEventsBound) return;
    sessionModalEventsBound = true;

    // 取消 / 保存
    document.getElementById('session-modal-cancel').addEventListener('click', closeSessionModal);
    document.getElementById('session-modal-ok').addEventListener('click', saveSessionModal);

    // 类型切换
    document.querySelectorAll('#session-modal-mode .mode-chip').forEach(chip => {
      chip.addEventListener('click', () => syncSessionModalMode(chip.dataset.mode));
    });

    // 快速加时长
    document.querySelectorAll('.duration-presets .chip').forEach(chip => {
      chip.addEventListener('click', () => {
        const addMin = Number(chip.dataset.add);
        const hEl = document.getElementById('session-modal-hours');
        const mEl = document.getElementById('session-modal-minutes');
        let curMin = Number(hEl.value || 0) * 60 + Number(mEl.value || 0);
        curMin += addMin;
        hEl.value = Math.floor(curMin / 60);
        mEl.value = curMin % 60;
      });
    });

    // 删除
    document.getElementById('session-modal-delete').addEventListener('click', deleteSessionModal);
  }

  async function saveSessionModal() {
    const date = document.getElementById('session-modal-date').value;
    const time = document.getElementById('session-modal-time').value;
    const hours = Number(document.getElementById('session-modal-hours').value || 0);
    const minutes = Number(document.getElementById('session-modal-minutes').value || 0);
    const mode = document.querySelector('#session-modal-mode .mode-chip.chip-active')?.dataset.mode || 'stopwatch';
    const summary = document.getElementById('session-modal-summary').value;

    if (!date) { Toast('请选日期'); return; }
    const totalSec = hours * 3600 + minutes * 60;
    if (totalSec <= 0) { Toast('时长要大于 0'); return; }
    if (hours > 48) { Toast('时长太离谱, 限制 48 小时内'); return; }

    // 拼装 start_at: 'YYYY-MM-DD HH:MM:00'
    const start_at = `${date} ${time || '00:00'}:00`;

    try {
      if (sessionModalEditing) {
        // 编辑
        await window.api.sessions.update({
          id: sessionModalEditing,
          start_at,
          actual_seconds: totalSec,
          mode,
          summary
        });
        Toast('已更新');
      } else {
        // 新增
        await window.api.sessions.add({
          project_id: currentProjectId,
          start_at,
          actual_seconds: totalSec,
          mode,
          summary
        });
        Toast('已添加');
      }
      closeSessionModal();
      renderStats();
      await renderHeatmap();
      await renderRecentSessions();
    } catch (err) {
      Toast('保存失败: ' + (err.message || err));
    }
  }

  async function deleteSessionModal() {
    if (!sessionModalEditing) return;
    if (!confirm('确定要删除这条记录吗? 此操作不可撤销。')) return;
    try {
      await window.api.sessions.remove(sessionModalEditing);
      closeSessionModal();
      renderStats();
      await renderHeatmap();
      await renderRecentSessions();
      Toast('已删除');
    } catch (err) {
      Toast('删除失败: ' + (err.message || err));
    }
  }

  // flushNow 暴露给 app.js: 关窗前把未落盘的笔记强制写一次
  return { open, refresh, startInlineRename, openProjectEditor, flushNow: flushNotesSave };
})();