// ============================================================
// 项目列表页
// ============================================================

const ProjectsPage = (() => {
  let cachedProjects = [];
  let cachedTotals = new Map();      // id -> totalSeconds
  let cachedActive = new Map();      // id -> session (running/paused)

  function init() {
    bindToolbar();
  }

  function bindToolbar() {
    document.getElementById('project-add').addEventListener('click', createProject);
    document.getElementById('project-new-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') createProject();
    });
  }

  async function createProject() {
    const nameEl = document.getElementById('project-new-name');
    const targetEl = document.getElementById('project-new-target');
    const colorEl = document.getElementById('project-new-color');
    const name = nameEl.value.trim();
    if (!name) {
      nameEl.focus();
      return;
    }
    const target = targetEl.value ? Number(targetEl.value) : null;
    const color = colorEl.value;
    await window.api.projects.create({ name, color, target_minutes: target });
    nameEl.value = '';
    targetEl.value = '';
    await invalidate();
    Toast('项目已创建');
  }

  /**
   * 暴露给 ProjectDetailPage: 项目被改了/删了/计时结束后, 列表要刷新
   */
  async function invalidate() {
    await render();
  }

  async function render() {
    cachedProjects = await window.api.projects.list({ includeArchived: false });
    const active = await window.api.sessions.listActive();
    cachedActive = new Map(active.map(s => [s.project_id, s]));

    cachedTotals = new Map();
    for (const p of cachedProjects) {
      cachedTotals.set(p.id, await window.api.projects.totalSeconds(p.id));
    }

    const grid = document.getElementById('projects-grid');
    const empty = document.getElementById('projects-empty');
    grid.innerHTML = '';

    if (!cachedProjects.length) {
      grid.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    grid.classList.remove('hidden');
    empty.classList.add('hidden');

    for (const p of cachedProjects) {
      grid.appendChild(renderCard(p));
    }
  }

  function renderCard(p) {
    const card = document.createElement('div');
    card.className = 'project-card';
    card.dataset.id = p.id;

    const color = p.color || '#2f6feb';
    const totalSec = cachedTotals.get(p.id) || 0;
    const active = cachedActive.get(p.id);

    let badgeHtml = '';
    if (active) {
      if (active.status === 'running') {
        badgeHtml = `<span class="project-card-badge running">● 进行中</span>`;
      } else {
        badgeHtml = `<span class="project-card-badge paused">⏸ 暂停</span>`;
      }
    }

    let progressHtml = '';
    if (p.target_minutes && p.target_minutes > 0) {
      const targetSec = p.target_minutes * 60;
      const ratio = Math.min(1, totalSec / targetSec);
      const done = ratio >= 1;
      progressHtml = `
        <div class="project-card-progress">
          <div class="project-card-progress-bar ${done ? 'done' : ''}" style="width:${ratio * 100}%"></div>
        </div>
        <div class="project-card-progress-text">${formatHumanCN(totalSec)} / ${p.target_minutes} 分钟${done ? ' · 已达成' : ''}</div>
      `;
    } else {
      progressHtml = `<div class="project-card-progress-text">${formatHumanCN(totalSec)} 累计</div>`;
    }

    card.innerHTML = `
      <div class="project-card-color" style="background:${color}"></div>
      <div class="project-card-name-row">
        <div class="project-card-name" title="双击或点 ✎ 可改名">${escapeHtml(p.name)}</div>
        <div class="project-card-actions">
          <button class="project-card-edit" title="编辑项目" aria-label="编辑项目">
            <span class="ico">✎</span><span class="lbl">编辑</span>
          </button>
          <button class="project-card-del" title="删除项目" aria-label="删除项目">
            <span class="ico">✕</span><span class="lbl">删除</span>
          </button>
        </div>
      </div>
      <div class="project-card-desc">${escapeHtml(p.description || '点击进入查看热力图 / 笔记 / 计时')}</div>
      <div class="project-card-meta">
        <div class="project-card-total">${formatHumanCN(totalSec)}<span class="unit"></span></div>
        ${badgeHtml}
      </div>
      ${progressHtml}
    `;

    // 点卡片进详情
    card.addEventListener('click', (e) => {
      // 排除删除/编辑按钮 以及 正在编辑中的 input
      if (e.target.closest('.project-card-del')) return;
      if (e.target.closest('.project-card-edit')) return;
      if (e.target.closest('.project-card-name-edit')) return;
      App.showPage('project-detail');
      ProjectDetailPage.open(p.id);
    });

    // 删除按钮
    card.querySelector('.project-card-del').addEventListener('click', (e) => {
      e.stopPropagation();
      Modal.open({
        title: '删除项目?',
        desc: `"${p.name}" 的所有计时记录和笔记会被永久删除, 此操作不可撤销。`,
        onOk: async () => {
          await window.api.projects.remove({ id: p.id });
          await invalidate();
          Toast('已删除');
        }
      });
    });

    // 编辑按钮 → 弹出重命名 (含 name / desc / color / target_minutes)
    card.querySelector('.project-card-edit').addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof ProjectDetailPage !== 'undefined' && ProjectDetailPage.openProjectEditor) {
        // 复用详情页里的全字段编辑器 (详情页里也有同名按钮)
        ProjectDetailPage.openProjectEditor(p, async () => {
          await invalidate();
          if (ProjectDetailPage.refresh) {
            await ProjectDetailPage.refresh();
          }
        });
      } else {
        Toast('编辑器暂不可用 (详情页未加载)');
      }
    });

    // 双击名字 → 快速改名
    card.querySelector('.project-card-name').addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startQuickRename(card, p, async () => {
        await invalidate();
        if (typeof ProjectDetailPage !== 'undefined' && ProjectDetailPage.refresh) {
          await ProjectDetailPage.refresh();
        }
      });
    });

    return card;
  }

  /**
   * 双击卡片名称的快速改名 (只改 name)
   */
  function startQuickRename(card, p, onDone) {
    const nameEl = card.querySelector('.project-card-name');
    if (!nameEl || nameEl.classList.contains('editing')) return;

    const original = p.name;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'project-card-name-edit';
    input.value = original;
    input.maxLength = 80;
    input.spellcheck = false;
    nameEl.classList.add('editing');
    nameEl.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    async function commit() {
      if (finished) return;
      finished = true;
      const next = input.value.trim();
      if (next && next !== original) {
        try {
          await window.api.projects.update({ id: p.id, name: next });
          p.name = next;          // 本地缓存也更新, 避免下次显示不一致
          Toast('已重命名');
        } catch (err) {
          Toast('保存失败: ' + (err.message || err));
        }
      }
      await onDone();
    }
    function cancel() {
      if (finished) return;
      finished = true;
      onDone();
    }
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        input.blur();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        cancel();
      } else if (ev.key === ' ' || ev.key === 'Spacebar') {
        // 防止空格触发卡片的 "click" (textarea 不受影响)
        ev.stopPropagation();
      }
    });
    // 阻止 input 上的 click 冒泡到卡片
    input.addEventListener('click', (ev) => ev.stopPropagation());
    input.addEventListener('mousedown', (ev) => ev.stopPropagation());
    input.addEventListener('blur', commit);
  }

  // 当用户离开列表页 / 切到详情页, 自动 refresh (让其他正在跑的项目也更新徽章)
  let tickHandle = null;
  function startTicking() {
    stopTicking();
    tickHandle = setInterval(async () => {
      if (document.querySelector('.page[data-page="projects"]:not(.hidden)')) {
        await render();
      }
    }, 5000);  // 5 秒一次
  }
  function stopTicking() {
    if (tickHandle) { clearInterval(tickHandle); tickHandle = null; }
  }

  return { init, render, invalidate, startTicking, stopTicking };
})();