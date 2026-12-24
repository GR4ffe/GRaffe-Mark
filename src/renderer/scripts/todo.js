// ============================================================
// Todo 页面
// - 三状态: 待办 (0) / 正在做 (1) / 已完成 (2)
// - 点击 cycle: 待办 → 正在做 → 已完成 (弹评语) → 待办
// - 双击内容行编辑
//
// [子任务 2026-11-04] 每条 todo 右侧有下拉箭头, 展开看子任务
// - 待办 / 进行中: 始终显示箭头 (没有子任务时展开就是创建入口)
// - 已完成: 只有存在子任务时才显示箭头
// - 子任务同样是三态: 未做 (0) / 进行中 (1) / 已完成 (2)
// ============================================================

const TodoPage = (() => {
  let currentFilter = 'all';
  let cache = [];
  let subMap = {};             // todoId -> [subtask]
  const expanded = new Set();  // 展开中的 todoId (跨 refresh 保持)
  let pendingFocus = null;     // 添加子任务后要把焦点还给哪个 todo 的输入框

  const $list    = document.getElementById('todo-list');
  const $empty   = document.getElementById('todo-empty');
  const $input   = document.getElementById('todo-input');
  const $add     = document.getElementById('todo-add');
  const $filters = document.querySelectorAll('.todo-filters .chip');

  // ===== 拖动排序 [2026-11-04 初版 / 2026-11-05 重做视觉层] =====
  // 放弃 HTML5 draggable: 它的拖影是系统生成的半透明"糊影", 光标也被系统接管
  // (永远显示禁止符号或默认箭头), 观感很廉价。改成 pointer 事件手搓:
  //   · 整行用 fixed 克隆节点 1:1 跟随指针, 不透明、带投影
  //   · 原行淡出作占位
  //   · 光标全程 grabbing
  // 顺序计算 / 插入线逻辑与初版完全一致, 只换视觉载体。
  const DRAG = { session: null, THRESHOLD: 5 };
  let suppressClickUntil = 0;

  function clearDropMarks() {
    if (!$list.querySelectorAll) return;
    const marks = $list.querySelectorAll('.todo-item.drop-before, .todo-item.drop-after');
    for (let i = 0; i < marks.length; i++) {
      marks[i].classList.remove('drop-before', 'drop-after');
    }
  }

  function itemAt(x, y) {
    if (!document.elementFromPoint) return null;
    const el = document.elementFromPoint(x, y);
    if (!el || !el.closest) return null;
    return el.closest('.todo-item');
  }

  async function moveTodo(fromId, toId, putAfter, status) {
    const ids = cache.filter(x => x.status === status).map(x => x.id);
    const from = ids.indexOf(fromId);
    if (from === -1) return;
    ids.splice(from, 1);
    let to = ids.indexOf(toId);
    if (to === -1) return;
    if (putAfter) to += 1;
    ids.splice(to, 0, fromId);
    try {
      await window.api.todos.reorder({ ids });
    } catch (e) {
      console.warn('[todo] 排序保存失败:', e && e.message);
    }
    await refresh();
  }

  // 拖动开始: 造一个 1:1 的行克隆贴在指针上, 原行淡出占位
  function spawnGhost(sess) {
    const rect = sess.li.getBoundingClientRect();
    const ghost = sess.li.cloneNode(true);
    // 展开态的子任务面板不带进拖影, 否则拖影又长又没法看
    const panel = ghost.querySelector && ghost.querySelector('.todo-subpanel');
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    if (ghost.classList) {
      ghost.classList.remove('drop-before', 'drop-after', 'todo-expanded', 'todo-drag-src');
      ghost.classList.add('todo-drag-ghost');
    }
    ghost.style.width = rect.width + 'px';
    ghost.style.left = rect.left + 'px';
    ghost.style.top = rect.top + 'px';
    document.body.appendChild(ghost);
    sess.ghost = ghost;
    sess.rectTop = rect.top;
    sess.li.classList.add('todo-drag-src');
    document.body.classList.add('todo-dragging');
  }

  function onPointerMove(e) {
    const sess = DRAG.session;
    if (!sess) return;
    const dy = e.clientY - sess.startY;
    const dx = e.clientX - sess.startX;

    // 位移超过阈值才算拖动, 否则让人正常点击 / 双击
    if (!sess.active) {
      if (Math.abs(dy) < DRAG.THRESHOLD && Math.abs(dx) < DRAG.THRESHOLD) return;
      sess.active = true;
      spawnGhost(sess);
    }

    // 拖影跟随: 相对原位置平移, 手指始终"握"在按下那一点
    if (sess.ghost) {
      sess.ghost.style.transform = 'translateY(' + (e.clientY - sess.startY) + 'px)';
    }

    // 命中检测 -> 插入线 (ghost 是 pointer-events:none, 不会挡路)
    const over = itemAt(e.clientX, e.clientY);
    clearDropMarks();
    sess.targetId = null;
    sess.putAfter = false;
    if (over && over !== sess.li) {
      const overStatus = Number(over.dataset ? over.dataset.status : NaN);
      if (overStatus === sess.status) {
        const r = over.getBoundingClientRect();
        const after = (e.clientY - r.top) > r.height / 2;
        over.classList.add(after ? 'drop-after' : 'drop-before');
        sess.targetId = Number(over.dataset.id);
        sess.putAfter = after;
      }
    }
    // 跨组时拖影压暗一点, 暗示"放不进去"
    if (sess.ghost && over && over !== sess.li && Number(over.dataset ? over.dataset.status : NaN) !== sess.status) {
      sess.ghost.classList.add('todo-drag-ghost-invalid');
    } else if (sess.ghost) {
      sess.ghost.classList.remove('todo-drag-ghost-invalid');
    }
  }

  function onPointerUp() {
    const sess = DRAG.session;
    DRAG.session = null;
    if (typeof window !== 'undefined' && window.removeEventListener) {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    }
    if (!sess) return;

    if (sess.ghost && sess.ghost.parentNode) sess.ghost.parentNode.removeChild(sess.ghost);
    sess.li.classList.remove('todo-drag-src');
    document.body.classList.remove('todo-dragging');
    clearDropMarks();

    if (sess.active) {
      suppressClickUntil = Date.now() + 300;
      if (sess.targetId !== null && sess.targetId !== sess.id) {
        moveTodo(sess.id, sess.targetId, sess.putAfter, sess.status);
      }
    }
  }

  // 状态常量 (跟 db.js 对齐)
  const STATUS = { PENDING: 0, IN_PROGRESS: 1, DONE: 2 };

  function statusLabel(s) {
    if (s === STATUS.PENDING)     return '待办';
    if (s === STATUS.IN_PROGRESS) return '正在做';
    if (s === STATUS.DONE)        return '已完成';
    return '未知';
  }

  function bindFilters() {
    $filters.forEach(btn => {
      btn.addEventListener('click', () => {
        $filters.forEach(b => b.classList.remove('chip-active'));
        btn.classList.add('chip-active');
        currentFilter = btn.dataset.filter;
        render();
      });
    });
  }

  function bindInput() {
    const doAdd = async () => {
      const text = $input.value.trim();
      if (!text) return;
      await window.api.todos.create({ content: text });
      $input.value = '';
      await refresh();
      $input.focus();
    };
    $add.addEventListener('click', doAdd);
    $input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doAdd();
    });
  }

  async function refresh() {
    cache = await window.api.todos.list();
    // 子任务一次全量取回, 避免每条 todo 各发一次 IPC
    let subs = [];
    try {
      subs = (await window.api.subtasks.listAll()) || [];
    } catch (e) {
      subs = [];
      console.warn('[todo] 子任务读取失败:', e && e.message);
    }
    subMap = {};
    for (const s of subs) {
      if (!subMap[s.todo_id]) subMap[s.todo_id] = [];
      subMap[s.todo_id].push(s);
    }
    render();
  }

  function visible() {
    if (currentFilter === 'pending')   return cache.filter(t => t.status === STATUS.PENDING);
    if (currentFilter === 'inprogress')return cache.filter(t => t.status === STATUS.IN_PROGRESS);
    if (currentFilter === 'done')      return cache.filter(t => t.status === STATUS.DONE);
    return cache;
  }

  function render() {
    const list = visible();
    $list.innerHTML = '';

    if (!list.length) {
      $empty.classList.remove('hidden');
      return;
    }
    $empty.classList.add('hidden');

    for (const t of list) {
      $list.appendChild(renderItem(t));
    }

    // 连续添加子任务: 重绘后把焦点还回去
    if (pendingFocus != null) {
      const el = $list.querySelector(
        '.todo-item[data-id="' + pendingFocus + '"] .todo-subadd input'
      );
      if (el) el.focus();
      pendingFocus = null;
    }
  }

  function renderItem(t) {
    const subs = subMap[t.id] || [];
    const li = document.createElement('li');
    li.className = 'todo-item todo-status-' + t.status;
    li.dataset.id = t.id;
    li.dataset.status = t.status;
    // [拖动排序] 不用 HTML5 draggable, 走 pointer 事件自绘拖影, 见下方 pointerdown
    if (expanded.has(t.id)) li.classList.add('todo-expanded');

    const row = document.createElement('div');
    row.className = 'todo-row';

    // 状态勾选框
    const check = document.createElement('div');
    let checkClass = 'todo-check';
    let checkText = '';
    let checkTitle = '';
    if (t.status === STATUS.PENDING) {
      checkClass += ' pending';
      checkText = '';
      checkTitle = '点击开始做';
    } else if (t.status === STATUS.IN_PROGRESS) {
      checkClass += ' in-progress';
      checkText = '◐';
      checkTitle = '正在做 · 点击标记完成';
    } else {
      checkClass += ' done';
      checkText = '✓';
      checkTitle = '已完成 · 点击取消完成';
    }
    check.className = checkClass;
    check.textContent = checkText;
    check.title = checkTitle;
    check.addEventListener('click', (e) => { e.stopPropagation(); onToggle(t); });
    row.appendChild(check);

    // 内容
    const content = document.createElement('div');
    let contentClass = 'todo-content';
    if (t.status === STATUS.DONE) contentClass += ' completed';
    if (t.status === STATUS.IN_PROGRESS) contentClass += ' in-progress';
    content.className = contentClass;
    content.textContent = t.content;
    // 双击进入编辑 (刚拖完的 300ms 内忽略, 避免拖完手一抖就进编辑态)
    content.addEventListener('dblclick', () => {
      if (suppressClickUntil && Date.now() < suppressClickUntil) return;
      editInline(t, content);
    });
    row.appendChild(content);

    // 状态徽章 (只对正在做显示)
    if (t.status === STATUS.IN_PROGRESS) {
      const badge = document.createElement('span');
      badge.className = 'todo-badge-inprogress';
      badge.textContent = '进行中';
      row.appendChild(badge);
    }

    // 操作
    const actions = document.createElement('div');
    actions.className = 'todo-actions';

    // 正在做时显示一个"取消"按钮 (回到待办)
    if (t.status === STATUS.IN_PROGRESS) {
      const btnCancel = document.createElement('button');
      btnCancel.textContent = '取消';
      btnCancel.title = '回到待办';
      btnCancel.addEventListener('click', () => onCancelProgress(t));
      actions.appendChild(btnCancel);
    }

    const btnEdit = document.createElement('button');
    btnEdit.textContent = '编辑';
    btnEdit.addEventListener('click', () => editInline(t, content));
    actions.appendChild(btnEdit);

    const btnDel = document.createElement('button');
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', () => onDelete(t));
    actions.appendChild(btnDel);

    row.appendChild(actions);

    // ---- 子任务: 进度 + 下拉箭头 ----
    if (subs.length) {
      const doneCount = subs.filter(s => s.status === STATUS.DONE).length;
      const prog = document.createElement('span');
      prog.className = 'todo-sub-progress';
      if (doneCount === subs.length) prog.classList.add('all-done');
      prog.textContent = doneCount + '/' + subs.length;
      prog.title = '子任务完成 ' + doneCount + ' / ' + subs.length;
      row.appendChild(prog);
    }

    // 已完成的任务只在有子任务时给箭头; 其余状态始终给 (空的时候用来创建)
    const showToggle = t.status !== STATUS.DONE || subs.length > 0;
    if (showToggle) {
      const isOpen = expanded.has(t.id);
      const toggle = document.createElement('button');
      toggle.className = 'todo-toggle' + (isOpen ? ' open' : '');
      toggle.type = 'button';
      toggle.setAttribute('aria-label', isOpen ? '收起子任务' : '展开子任务');
      toggle.title = isOpen
        ? '收起子任务'
        : (subs.length ? '展开子任务 (' + subs.length + ')' : '添加子任务');
      toggle.addEventListener('click', (e) => {
        e.stopPropagation();
        if (expanded.has(t.id)) expanded.delete(t.id);
        else expanded.add(t.id);
        render();
        // 展开空面板时直接把光标放进输入框
        if (expanded.has(t.id) && !subs.length) {
          const el = $list.querySelector(
            '.todo-item[data-id="' + t.id + '"] .todo-subadd input'
          );
          if (el) el.focus();
        }
      });
      row.appendChild(toggle);
    }

    li.appendChild(row);

    // meta
    const meta = document.createElement('div');
    meta.className = 'todo-meta';
    let metaHtml = `<span><span class="label">创建:</span> ${formatDateTime(t.created_at) || '—'}</span>`;
    if (t.in_progress_at) {
      metaHtml += `<span><span class="label">开始:</span> ${formatDateTime(t.in_progress_at)}</span>`;
    }
    if (t.completed_at) {
      metaHtml += `<span><span class="label">完成:</span> ${formatDateTime(t.completed_at)}</span>`;
    }
    meta.innerHTML = metaHtml;
    li.appendChild(meta);

    // 评语
    if (t.comment) {
      const c = document.createElement('div');
      c.className = 'todo-comment';
      c.textContent = t.comment;   // [THEME-B] 去掉 💬 前缀，改由 CSS ::before 出「心得」标签
      li.appendChild(c);
    }

    // 子任务面板
    if (expanded.has(t.id)) {
      li.appendChild(renderSubPanel(t, subs));
    }

    // ---- 拖动排序: 整行实心跟随指针 (仅同状态组内) ----
    li.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;          // 只认左键
      const tgt = e.target;
      if (tgt && tgt.closest && tgt.closest('input, textarea, button, a, .todo-check')) return;
      DRAG.session = {
        id: t.id, status: t.status, li: li,
        startX: e.clientX, startY: e.clientY,
        active: false, targetId: null, putAfter: false, ghost: null
      };
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerUp);
    });

    return li;
  }

  // ---------- 子任务面板 ----------
  function renderSubPanel(t, subs) {
    const box = document.createElement('div');
    box.className = 'todo-subpanel';

    if (subs.length) {
      const ul = document.createElement('ul');
      ul.className = 'todo-sublist';
      for (const s of subs) ul.appendChild(renderSubItem(t, s));
      box.appendChild(ul);
    }
    // [子任务 2026-11-04] 无子任务时不显示提示文案, 直接出输入框

    // 添加行
    const addRow = document.createElement('div');
    addRow.className = 'todo-subadd';

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '添加子任务，回车保存';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '添加';

    const doAdd = async () => {
      const v = input.value.trim();
      if (!v) return;
      input.value = '';
      try {
        await window.api.subtasks.create({ todoId: t.id, content: v });
        expanded.add(t.id);
        pendingFocus = t.id;
        await refresh();
      } catch (e) {
        Toast('添加失败: ' + (e && e.message ? e.message : '未知错误'));
      }
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
      if (e.key === 'Escape') { e.preventDefault(); expanded.delete(t.id); render(); }
    });
    btn.addEventListener('click', doAdd);

    addRow.appendChild(input);
    addRow.appendChild(btn);
    box.appendChild(addRow);

    return box;
  }

  function renderSubItem(t, s) {
    const li = document.createElement('li');
    li.className = 'todo-subitem todo-sub-status-' + s.status;

    const check = document.createElement('div');
    let cls = 'todo-subcheck';
    let txt = '';
    if (s.status === STATUS.PENDING) {
      cls += ' pending';
      check.title = '点击开始做';
    } else if (s.status === STATUS.IN_PROGRESS) {
      cls += ' in-progress';
      txt = '◐';
      check.title = '进行中 · 点击标记完成';
    } else {
      cls += ' done';
      txt = '✓';
      check.title = '已完成 · 点击恢复为未做';
    }
    check.className = cls;
    check.textContent = txt;
    check.addEventListener('click', (e) => { e.stopPropagation(); onToggleSub(s); });
    li.appendChild(check);

    const c = document.createElement('div');
    let cClass = 'todo-subcontent';
    if (s.status === STATUS.DONE) cClass += ' completed';
    if (s.status === STATUS.IN_PROGRESS) cClass += ' in-progress';
    c.className = cClass;
    c.textContent = s.content;
    c.addEventListener('dblclick', () => editSubInline(t, s, c));
    li.appendChild(c);

    const del = document.createElement('button');
    del.className = 'todo-subdel';
    del.type = 'button';
    del.textContent = '×';
    del.title = '删除子任务';
    del.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('删除这个子任务?\n\n' + s.content)) return;
      await window.api.subtasks.remove({ id: s.id });
      await refresh();
    });
    li.appendChild(del);

    return li;
  }

  /**
   * 子任务三态循环: 0 → 1 → 2 → 0
   * (子任务完成不弹评语, 那是父任务才有的待遇)
   */
  async function onToggleSub(s) {
    if (s.status === STATUS.PENDING) {
      await window.api.subtasks.start({ id: s.id });
    } else if (s.status === STATUS.IN_PROGRESS) {
      await window.api.subtasks.complete({ id: s.id });
    } else {
      await window.api.subtasks.uncomplete({ id: s.id });
    }
    await refresh();
  }

  function editSubInline(t, s, contentEl) {
    const old = s.content;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'todo-subedit';
    input.value = old;
    contentEl.replaceWith(input);
    input.focus();
    input.select();

    let committed = false;
    const commit = async (save) => {
      if (committed) return;
      committed = true;
      const next = save ? input.value.trim() : old;
      if (save && next && next !== old) {
        await window.api.subtasks.update({ id: s.id, content: next });
      }
      await refresh();
    };
    input.addEventListener('blur', () => commit(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(true); }
      if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    });
  }

  // ---------- 父任务操作 ----------
  function editInline(t, contentEl) {
    const old = t.content;
    const input = document.createElement('input');
    input.type = 'text';
    input.value = old;
    input.style.width = '100%';
    contentEl.replaceWith(input);
    input.focus();
    input.select();

    let committed = false;
    const commit = async (save) => {
      if (committed) return;
      committed = true;
      const newContent = save ? input.value.trim() : old;
      if (save && newContent && newContent !== old) {
        await window.api.todos.update({ id: t.id, content: newContent });
        Toast('已更新');
      }
      await refresh();
    };
    input.addEventListener('blur', () => commit(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter')  { e.preventDefault(); commit(true); }
      if (e.key === 'Escape') { e.preventDefault(); commit(false); }
    });
  }

  /**
   * 点击状态圈: 三态循环
   * 0 → 1 (start, 无评语)
   * 1 → 2 (弹评语)
   * 2 → 0 (uncomplete)
   */
  async function onToggle(t) {
    if (t.status === STATUS.PENDING) {
      // 待办 → 正在做
      await window.api.todos.start({ id: t.id });
      Toast('开始做！💪');
      await refresh();
    } else if (t.status === STATUS.IN_PROGRESS) {
      // 正在做 → 已完成 (弹评语)
      Modal.open({
        title: '标记完成',
        desc:  t.content,
        defaultComment: '',
        onOk: async (comment) => {
          await window.api.todos.complete({ id: t.id, comment });
          Toast('已完成 🎉');
          await refresh();
        }
      });
    } else {
      // 已完成 → 待办
      await window.api.todos.uncomplete({ id: t.id });
      Toast('已恢复为待办');
      await refresh();
    }
  }

  /**
   * 正在做 → 待办 (取消进度)
   */
  async function onCancelProgress(t) {
    await window.api.todos.cancelProgress({ id: t.id });
    Toast('已回到待办');
    await refresh();
  }

  async function onDelete(t) {
    const subs = subMap[t.id] || [];
    let msg = `删除这条待办?\n\n${t.content}`;
    if (subs.length) msg += `\n\n（它下面的 ${subs.length} 个子任务会一起删掉）`;
    if (!confirm(msg)) return;
    await window.api.todos.remove({ id: t.id });
    expanded.delete(t.id);
    Toast('已删除');
    await refresh();
  }

  function init() {
    bindFilters();
    bindInput();
    refresh();
  }

  return { init, refresh, STATUS };
})();
