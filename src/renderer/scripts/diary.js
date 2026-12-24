// ============================================================
// 日记页 - 三状态机 (EMPTY / PREVIEW / EDITING)
//
// 状态说明:
//   EMPTY   - 该日期没有日记, 显示引导卡片
//   PREVIEW - 已保存的日记, 渲染好的文档视图 (标题可内联改)
//   EDITING - 用户点击"编辑"或"开始记录"后, 显示工具栏+textarea
//
// 切换规则:
//   EMPTY   --点"开始记录"--> EDITING
//   PREVIEW --点"编辑"--> EDITING
//   EDITING --点"完成"-->  保存 -> PREVIEW (内容空 -> EMPTY)
//   EDITING --点"取消"-->  丢弃 -> PREVIEW (内容空 -> EMPTY)
//   PREVIEW --title blur + 有改动--> 静默保存
//   任意状态 --切换日期--> 若 dirty 先自动保存, 再加载新日期
//
// Ctrl/Cmd+S: PREVIEW 时保存标题, EDITING 时保存+退出
// ============================================================

const DiaryPage = (() => {
  // ---------- DOM ----------
  const $status     = document.getElementById('diary-status');
  const $title      = document.getElementById('diary-title');

  const $btnEdit    = document.getElementById('diary-edit-btn');
  const $btnDone    = document.getElementById('diary-done-btn');
  const $btnCancel  = document.getElementById('diary-cancel-btn');
  const $btnStart   = document.getElementById('diary-start-btn');

  const $viewEmpty   = document.getElementById('diary-empty');
  const $viewPreview = document.getElementById('diary-preview');
  const $viewEditor  = document.getElementById('diary-editor');

  // ---------- State ----------
  const Mode = Object.freeze({ EMPTY: 'empty', PREVIEW: 'preview', EDITING: 'editing' });
  let mode = Mode.EMPTY;
  let currentDate = '';
  let diary = { title: '', content: '', updated_at: '' };  // 当前已知的(服务端)版本
  let dirty = false;
  // 把多次 save 串行化, 避免竞态
  let saveQueue = Promise.resolve();
  // 缓存所有有日记的日期 (用于日历上显示"有内容"标记)
  let diaryDates = new Set();

  // ---------- 视图切换 ----------
  function setStatus(text, kind = '') {
    $status.textContent = text || '';
    $status.className = 'small ' + (kind === 'dirty' ? 'diary-status-dirty' : 'muted');
  }

  function applyMode() {
    // 三个视图区域: 同一时刻只显示一个
    $viewEmpty.classList.toggle('hidden',   mode !== Mode.EMPTY);
    $viewPreview.classList.toggle('hidden', mode !== Mode.PREVIEW);
    $viewEditor.classList.toggle('hidden',  mode !== Mode.EDITING);

    // 标题: EMPTY 时不显示, PREVIEW/EDITING 时显示
    $title.classList.toggle('hidden', mode === Mode.EMPTY);
    $title.disabled = (mode === Mode.EMPTY);

    // 顶部按钮
    $btnEdit.classList.toggle('hidden',   mode !== Mode.PREVIEW);
    $btnDone.classList.toggle('hidden',   mode !== Mode.EDITING);
    $btnCancel.classList.toggle('hidden', mode !== Mode.EDITING);

    // 填充视图
    if (mode === Mode.PREVIEW) {
      renderPreview();
      $title.value = diary.title || '';
      setStatus(diary.updated_at ? `最后修改: ${diary.updated_at}` : '尚未保存');
    } else if (mode === Mode.EDITING) {
      $title.value = diary.title || '';
      Editor.setValue(diary.content || '');
      setStatus('● 编辑中', 'dirty');
      setTimeout(() => Editor.focus(), 30);
    } else {
      setStatus('');
    }
  }

  function renderPreview() {
    const md = diary.content || '';
    const title = (diary.title || '').trim();
    let html = Markdown.render(md);
    // [修复] 原来只渲染正文, 于是"只写了标题、正文还空"的日记
    // 预览区是一片空白, 看起来像没保存。这里把标题补成首行。
    if (!html.trim() && title) {
      html = `<h2>${escapeHtml(title)}</h2>`;
    }
    $viewPreview.innerHTML = html;
  }

  // ---------- 模式判定 ----------
  // EMPTY: 数据库里没记录 OR 标题+内容都为空
  // PREVIEW: 有标题或内容
  function determineMode(d) {
    if (!d) return Mode.EMPTY;
    if ((d.title || '').trim() === '' && (d.content || '').trim() === '') return Mode.EMPTY;
    return Mode.PREVIEW;
  }

  // ---------- 数据加载 ----------
  async function load(date) {
    // 切日期前: 若有未保存内容, 先自动保存当前
    if (dirty && currentDate && (mode === Mode.EDITING || mode === Mode.PREVIEW)) {
      try {
        await save({ silent: true });
      } catch (_) {
        // 存不下就不要切走, 否则当前日期的内容会被新日期的数据顶掉
        Toast('当前日记保存失败, 请处理后重试');
        return;
      }
    }

    currentDate = date;
    if (window.DatePicker) window.DatePicker.setDate(date);
    const row = await window.api.diaries.getByDate({ date });
    if (window.DatePicker) window.DatePicker.refresh();
    diary = {
      title: row.title || '',
      content: row.content || '',
      updated_at: row.updated_at || ''
    };
    dirty = false;
    mode = determineMode(diary);
    applyMode();
  }

  // ---------- 保存 ----------
  // [修复 2026-10-26] editSeq 解决"边存边打字丢字":
  //   原来 save() 在 await IPC 期间会无条件把 dirty 重置为 false。
  //   如果用户正好在这几十毫秒里继续输入, 那次输入把 dirty 置 true 后
  //   立刻又被旧的那次 save 抹平, 于是后续不再触发自动保存, 尾巴丢掉。
  //   现在每次输入都 +1, save 拿到快照版本号, 回来时只在自己版本
  //   仍然是最新时才清 dirty。
  let editSeq = 0;

  function save({ silent = false } = {}) {
    // 串行化: 上一个保存没完就排队等
    //
    // [修复 2026-10-26] 原写法 `saveQueue = saveQueue.then(work).catch(err => { ...; throw err; })`
    // 会让 saveQueue 进入 rejected 状态; 之后每一次 saveQueue.then(work)
    // 都会跳过 work 直接落到 catch 再 throw —— 也就是一次写盘失败
    // (比如磁盘满、库被锁) 之后, 本进程内所有自动保存/手动保存永久失效,
    // 且界面上只会反复弹"保存失败"。这里把队列本身接住错误,
    // 只把 reject 交给当前这次调用的返回值。
    const run = saveQueue.then(async () => {
      if (!currentDate) return null;
      const seqAtStart = editSeq;
      const title = $title.value;
      const content = (mode === Mode.EDITING) ? Editor.getValue() : (diary.content || '');
      // 没改动就别浪费 IPC
      if (!dirty && title === diary.title && content === diary.content) {
        return null;
      }
      const row = await window.api.diaries.save({
        date: currentDate,
        title,
        content
      });
      diary = {
        title: row.title || '',
        content: row.content || '',
        updated_at: row.updated_at || ''
      };
      // 仅当这期间用户没有再输入, 才认为已完全落盘
      if (editSeq === seqAtStart) {
        dirty = false;
        setStatus(`最后修改: ${row.updated_at}`);
      } else {
        // 期间又改过: 保持 dirty, 立刻排下一次保存
        setStatus('● 有未保存的修改', 'dirty');
        scheduleAutoSave();
      }
      if (!silent) Toast('已保存');

      // 同步日历的"有内容"标记:
      // - 真有内容 -> 加入 Set
      // - 清空了   -> 移除 Set
      const hasContentNow = (row.title && row.title.trim()) || (row.content && row.content.trim());
      if (hasContentNow) {
        diaryDates.add(currentDate);
      } else {
        diaryDates.delete(currentDate);
      }
      if (window.DatePicker) window.DatePicker.refresh();
      return row;
    });

    // 队列自身必须始终是 resolved, 否则一次失败会毒化后续所有保存
    saveQueue = run.catch(() => null);

    // 只把错误抛给这次调用方; 失败时保持 dirty, 让自动保存能重试
    return run.catch(err => {
      console.error('[diary] save failed:', err);
      dirty = true;
      setStatus('● 保存失败, 稍后重试', 'dirty');
      if (!silent) Toast('保存失败: ' + (err && err.message ? err.message : err));
      scheduleAutoSave();
      throw err;
    });
  }

  // ---------- 模式切换操作 ----------
  function enterEdit() {
    if (mode === Mode.EDITING) return;
    // 把当前 diary 的内容作为编辑起点
    dirty = false;
    mode = Mode.EDITING;
    applyMode();
  }

  async function exitEdit({ saveChanges = true } = {}) {
    if (saveChanges) {
      // [修复] 保存期间用户若继续输入, dirty 会被保留 (见 save 里的 editSeq),
      // 这时不能直接切回预览态 —— 相当于把刚打的字丢了。循环补存直到干净。
      // 保存失败时不要卡在编辑态无法退出: 捕获后保持 dirty, 由自动保存继续重试。
      for (let i = 0; i < 3 && dirty; i++) {
        try {
          await save({ silent: true });
        } catch (_) {
          break;    // 已 Toast, dirty 仍在, 自动保存会接着补
        }
      }
      if (dirty) {
        // 还没落盘成功: 留在编辑态, 避免用旧内容覆盖屏幕
        return;
      }
    } else {
      // 取消: 从服务端重新拉取, 丢弃改动
      const row = await window.api.diaries.getByDate({ date: currentDate });
      diary = {
        title: row.title || '',
        content: row.content || '',
        updated_at: row.updated_at || ''
      };
      dirty = false;
    }
    // 保存/取消后, 重新决定显示哪个状态
    mode = determineMode(diary);
    applyMode();
  }

  // ---------- 事件绑定 ----------
  function bind() {
    // 日期选择器: 自定义组件
    if (window.DatePicker) {
      window.DatePicker.init({
        trigger: '#date-picker-trigger',
        popup: '#date-picker-popup',
        value: '#date-picker-value',
        title: '#date-picker-title',
        days: '#date-picker-days',
        prev: '#date-picker-prev',
        next: '#date-picker-next',
        initialDate: currentDate,
        hasContent: (dateStr) => diaryDates.has(dateStr),
        onChange: (dateStr) => { if (dateStr !== currentDate) load(dateStr); }
      });
    }

    // PREVIEW 态入口
    $btnEdit.addEventListener('click', enterEdit);

    // EMPTY 态入口 (CTA 大按钮)
    $btnStart.addEventListener('click', enterEdit);

    // EDITING 态退出
    $btnDone.addEventListener('click', async () => {
      const wasDirty = dirty;
      await exitEdit({ saveChanges: true });
      // 只有真的落盘干净才提示已保存, 否则会骗人
      if (!dirty) Toast('已保存');
      else if (wasDirty) Toast('保存未完成, 仍在重试');
    });
    $btnCancel.addEventListener('click', async () => {
      await exitEdit({ saveChanges: false });
    });

    // 标题输入: 标脏
    $title.addEventListener('input', () => {
      if (mode === Mode.EMPTY) return;
      editSeq++;                       // [修复] 记录"又改了一次"
      if ($title.value !== (diary.title || '')) {
        dirty = true;
        setStatus('● 有未保存的修改', 'dirty');
      } else if (!EditorIsDirty()) {
        // 标题回到原值, 且内容也没改
        dirty = false;
        setStatus(diary.updated_at ? `最后修改: ${diary.updated_at}` : '');
      }
    });

    // PREVIEW 态标题失焦 -> 静默保存
    $title.addEventListener('blur', async () => {
      if (mode === Mode.PREVIEW && dirty) {
        try { await save({ silent: true }); } catch (_) { /* 已 Toast, dirty 保留待重试 */ }
      }
    });

    // PREVIEW 态标题回车 -> 失焦保存
    $title.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $title.blur();
      }
    });

    // 全局快捷键 Ctrl/Cmd+S
    document.addEventListener('keydown', (e) => {
      const diaryPage = document.querySelector('.page[data-page="diary"]');
      if (diaryPage.classList.contains('hidden')) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (mode === Mode.EDITING) {
          exitEdit({ saveChanges: true }).then(() => { if (!dirty) Toast('已保存'); });
        } else if (mode === Mode.PREVIEW && dirty) {
          save({ silent: false }).catch(() => {});   // 成功/失败提示都在 save 内部
        }
      }
    });

    // 离开页面 / 关窗前: 若有改动, 尽量落盘
    // [修复] beforeunload 里的 async 保存基本来不及, 所以:
    //   1) 页面可见性变化时立刻 flush
    //   2) 主进程 before-quit 时会通过 IPC 请求渲染端 flush
    window.addEventListener('beforeunload', () => {
      flushNow();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushNow();
    });
  }

  // 判断编辑器内容是否与已保存内容不同 (用于标题回到原值时取消 dirty)
  function EditorIsDirty() {
    if (mode !== Mode.EDITING) return false;
    return (Editor.getValue() || '') !== (diary.content || '');
  }

  // 监听编辑器内容变化, 同步 dirty 状态
  function bindEditorDirty() {
    const $ta = document.getElementById('diary-content');
    $ta.addEventListener('input', () => {
      if (mode !== Mode.EDITING) return;
      editSeq++;                       // [修复] 记录"又改了一次"
      const cur = Editor.getValue() || '';
      if (cur !== (diary.content || '')) {
        dirty = true;
        setStatus('● 有未保存的修改', 'dirty');
        scheduleAutoSave();          // [修复] 编辑中自动落盘
      } else if ($title.value === (diary.title || '')) {
        dirty = false;
        setStatus(diary.updated_at ? `最后修改: ${diary.updated_at}` : '');
      }
    });
  }

  // ---------- 自动保存 ----------
  // [修复 2026-10-26] 原实现只有"点完成/切日期"才保存, 一旦程序被强杀
  // 或崩溃, 正在写的内容全部丢失。beforeunload 里的异步 save 在 Electron
  // 里基本来不及执行, 所以补一个输入停顿即落盘的机制。
  let autoSaveTimer = null;
  function scheduleAutoSave() {
    if (autoSaveTimer) clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(async () => {
      autoSaveTimer = null;
      if (mode !== Mode.EDITING || !dirty) return;
      try {
        await save({ silent: true });
        setStatus(`已自动保存 ${new Date().toLocaleTimeString()}`);
      } catch (_) { /* save 内部已 Toast */ }
    }, 1200);
  }

  /** 立即落盘 (供主进程关窗前调用) */
  function flushNow() {
    if (autoSaveTimer) { clearTimeout(autoSaveTimer); autoSaveTimer = null; }
    if (!currentDate) return Promise.resolve(null);
    // [修复] 原来只判断 dirty; 但"标题改了没触发 dirty"等边界会漏。
    // 这里直接比一次实际内容, 有差异就存。
    const curTitle = $title.value;
    const curContent = (mode === Mode.EDITING) ? (Editor.getValue() || '') : (diary.content || '');
    const changed = curTitle !== (diary.title || '') || curContent !== (diary.content || '');
    if (!changed) return Promise.resolve(null);
    const seqBefore = editSeq;
    return save({ silent: true }).then((r) => {
      // 保存期间又改过: 再补一次, 尽量把尾巴写进去
      if (editSeq !== seqBefore) return save({ silent: true }).catch(() => null);
      return r;
    }).catch(() => null);
  }

  async function init() {
    // 拉取所有有日记的日期, 用于日历上显示小圆点
    try {
      const dates = await window.api.diaries.listAllDates();
      diaryDates = new Set(dates);
    } catch (_) {
      diaryDates = new Set();
    }
    bind();
    bindEditorDirty();
    Editor.init();
    const today = await window.api.todayKey();
    currentDate = today;
    await load(today);
  }

  return { init, flushNow };
})();
