// ============================================================
// 倒数日页面
// - 卡片网格展示每个倒数日
// - 每 60 秒 tick 一次, 实时刷新"天/小时"数字
// - 新建 / 编辑 / 删除都走同一个 modal
// ============================================================

const CountdownsPage = (() => {
  let cache = [];
  let tickHandle = null;

  function init() {
    bindToolbar();
    bindModal();
  }

  // ----- 时间工具 -----
  function targetDate(c) {
    // target_date 解释为当天 00:00 (本地)
    return new Date(c.target_date + 'T00:00:00');
  }

  /**
   * 计算 "还剩多少" 描述
   *
   * [修复 2026-10-26] 原实现有两处口径错误:
   * 1) 把"日历天数差"和"当天余下小时数"拼在一起显示,
   *    于是 10-26 12:00 到 10-27 00:00 (实际只剩 12 小时) 会显示成
   *    "1 天 12 小时", 读起来像 36 小时, 相差一天。
   * 2) target_date 表示的是"日期", 但判定用 msLeft>0 卡到 00:00 那一瞬,
   *    结果凡是"今天到期"的倒数日在当天 00:00 之后立刻显示成"已过 N 小时",
   *    而用户预期是"就是今天"。
   * 现在统一为日期语义: 以日历天差决定 today / future / past,
   * 数字部分以实际剩余(或已过)时长换算, 两者不再混算。
   */
  function computeDelta(c, now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const today = new Date(todayStr + 'T00:00:00');
    const target = targetDate(c);

    // 日历天数差 (today 的 00:00 与 target 的 00:00 之间)
    const dayDiff = Math.round((target - today) / 86400000);
    // 距目标时刻的精确差
    const msLeft = target.getTime() - now.getTime();
    const absSec = Math.floor(Math.abs(msLeft) / 1000);
    const absMin = Math.floor(absSec / 60);

    const days    = Math.floor(absSec / 86400);
    const hours   = Math.floor((absSec % 86400) / 3600);
    const minutes = Math.floor((absSec % 3600) / 60);

    let status;
    if (dayDiff > 0)       status = 'future';
    else if (dayDiff === 0) status = 'today';    // 今天就到期, 一律算"今天"
    else                    status = 'past';

    return {
      status,
      dayDiff,
      days,                       // 实际剩余(或已过)的整天数
      hours,
      minutes,
      totalHours: Math.floor(absMin / 60),
      totalMinutes: absMin,
      msLeft,
      // 距今的日历天数 (future/past 都取绝对值, 便于 UI 直读)
      calendarDays: Math.abs(dayDiff)
    };
  }

  function weekdayCN(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr + 'T00:00:00');
    if (isNaN(d.getTime())) return '';
    return ['日','一','二','三','四','五','六'][d.getDay()];
  }

  /** 安全渲染目标日期 (老数据可能有脏值, 别让整个卡片炸掉) */
  function targetLabel(c) {
    const raw = c && c.target_date ? String(c.target_date) : '';
    if (!raw) return '目标日期未设置';
    const w = weekdayCN(raw);
    return w ? `目标: ${escapeHtml(raw)} (周${w})` : `目标: ${escapeHtml(raw)}`;
  }

  // ----- 渲染 -----
  async function render() {
    cache = await window.api.countdowns.list({ includeArchived: false });
    const grid = document.getElementById('countdowns-grid');
    const empty = document.getElementById('countdowns-empty');
    grid.innerHTML = '';

    if (!cache.length) {
      grid.classList.add('hidden');
      empty.classList.remove('hidden');
      return;
    }
    grid.classList.remove('hidden');
    empty.classList.add('hidden');

    for (const c of cache) {
      grid.appendChild(renderCard(c));
    }
  }

  function renderCard(c) {
    const card = document.createElement('div');
    card.className = 'countdown-card';
    card.dataset.id = c.id;

    const color = c.color || '#2f6feb';

    const delta = computeDelta(c);

    // 状态 class
    // [修复] 去掉已废弃的 'today-past'; today 同时表示"就是今天"
    if (delta.status === 'past') {
      card.classList.add('is-past');
    } else if (delta.status === 'today') {
      card.classList.add('is-today-flag', 'is-soon');
    } else if (delta.dayDiff < 7) {
      card.classList.add('is-soon');
    }

    card.innerHTML = `
      <div class="countdown-card-color" style="background:${color}"></div>
      <div class="countdown-card-actions">
        <button class="countdown-card-del" title="删除">✕</button>
      </div>
      <div class="countdown-name">${escapeHtml(c.name)}</div>
      <div class="countdown-target">${targetLabel(c)}</div>
    `;

    // 主显示: 日历天数 + 精确时长 (两套口径分两行, 不再混算)
    const main = document.createElement('div');
    main.className = 'countdown-main';
    const days = document.createElement('div');
    days.className = 'countdown-days';
    const unit = document.createElement('div');
    unit.className = 'countdown-unit';

    const isPast = delta.status === 'past';
    const isToday = delta.status === 'today';

    // 注意: CSS 里 .is-today 会给 .countdown-days 加 "⚡ " 前缀,
    // .is-past 会加 "-" 前缀, 所以这里只放数字/短词, 别重复表达状态。
    if (isPast) {
      days.textContent = String(delta.calendarDays);
      unit.textContent = '天前';
    } else if (isToday) {
      days.textContent = '今天';
      unit.textContent = '';       // 状态已由 ⚡ + "今天" 表达, 底行再给精确时长
    } else {
      days.textContent = String(delta.calendarDays);
      unit.textContent = '天后';
    }
    if (isToday) {
      days.classList.add('is-today');
      unit.classList.add('is-today');
    }
    main.appendChild(days);
    main.appendChild(unit);
    card.appendChild(main);

    // 底部精度文字 (唯一一处给小时/分钟的地方)
    const hours = document.createElement('div');
    hours.className = 'countdown-hours';
    if (isPast) {
      hours.textContent = `已过 ${delta.totalHours} 小时 ${delta.minutes} 分钟`;
    } else if (isToday) {
      hours.textContent = delta.msLeft >= 0
        ? `就是今天 · 还剩 ${delta.totalHours} 小时 ${delta.minutes} 分钟 ⚡`
        : `今天 · 已过 ${delta.totalHours} 小时 ${delta.minutes} 分钟`;
    } else {
      hours.textContent = `精确剩余 ${delta.days} 天 ${delta.hours} 小时 ${delta.minutes} 分`;
    }
    card.appendChild(hours);

    // 点击编辑
    card.addEventListener('click', (e) => {
      if (e.target.closest('.countdown-card-del')) return;
      openModal(c);
    });
    card.querySelector('.countdown-card-del').addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm(`删除倒数日 "${c.name}"?`)) {
        window.api.countdowns.remove({ id: c.id }).then(async () => {
          await render();
          Toast('已删除');
        });
      }
    });

    return card;
  }

  // ----- 顶部工具栏 -----
  function bindToolbar() {
    const nameEl = document.getElementById('countdown-new-name');
    const dateEl = document.getElementById('countdown-new-date');
    const colorEl = document.getElementById('countdown-new-color');

    // 默认日期: 30 天后
    const future = new Date();
    future.setDate(future.getDate() + 30);
    const pad = (n) => String(n).padStart(2, '0');
    dateEl.value = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}`;

    document.getElementById('countdown-add').addEventListener('click', createCountdown);
    nameEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') createCountdown();
    });
  }

  async function createCountdown() {
    const nameEl = document.getElementById('countdown-new-name');
    const dateEl = document.getElementById('countdown-new-date');
    const colorEl = document.getElementById('countdown-new-color');
    const name = nameEl.value.trim();
    if (!name) { nameEl.focus(); return; }
    if (!dateEl.value) { dateEl.focus(); return; }
    await window.api.countdowns.create({
      name,
      target_date: dateEl.value,
      color: colorEl.value
    });
    nameEl.value = '';
    await render();
    Toast('已创建');
  }

  // ----- Modal -----
  let editingId = null;
  let modalColor = '#2f6feb';

  function openModal(c) {
    editingId = c ? c.id : null;
    const $modal = document.getElementById('countdown-modal');
    const $title = document.getElementById('countdown-modal-title');
    const $delete = document.getElementById('countdown-modal-delete');

    if (c) {
      $title.textContent = '编辑倒数日';
      $delete.classList.remove('hidden');
      document.getElementById('countdown-modal-name').value = c.name;
      document.getElementById('countdown-modal-date').value = c.target_date;
      modalColor = c.color || '#2f6feb';
    } else {
      $title.textContent = '新建倒数日';
      $delete.classList.add('hidden');
      document.getElementById('countdown-modal-name').value = '';
      const future = new Date();
      future.setDate(future.getDate() + 30);
      const pad = (n) => String(n).padStart(2, '0');
      document.getElementById('countdown-modal-date').value = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}`;
      modalColor = '#2f6feb';
    }
    syncPalette();
    $modal.classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('countdown-modal').classList.add('hidden');
    editingId = null;
  }

  function syncPalette() {
    document.querySelectorAll('#countdown-modal-palette .swatch').forEach(s => {
      s.classList.toggle('selected', s.dataset.color === modalColor);
    });
  }

  function bindModal() {
    document.querySelectorAll('#countdown-modal-palette .swatch').forEach(s => {
      s.addEventListener('click', () => {
        modalColor = s.dataset.color;
        syncPalette();
      });
    });
    document.getElementById('countdown-modal-cancel').addEventListener('click', closeModal);
    document.getElementById('countdown-modal-ok').addEventListener('click', async () => {
      const name = document.getElementById('countdown-modal-name').value.trim();
      const date = document.getElementById('countdown-modal-date').value;
      if (!name) { Toast('请填名字'); return; }
      if (!date) { Toast('请选日期'); return; }
      try {
        if (editingId) {
          await window.api.countdowns.update({
            id: editingId, name, target_date: date, color: modalColor
          });
          Toast('已更新');
        } else {
          await window.api.countdowns.create({
            name, target_date: date, color: modalColor
          });
          Toast('已创建');
        }
        closeModal();
        await render();
      } catch (err) {
        Toast('保存失败');
      }
    });
    document.getElementById('countdown-modal-delete').addEventListener('click', async () => {
      if (!editingId) return;
      if (!confirm('删除这个倒数日?')) return;
      try {
        await window.api.countdowns.remove({ id: editingId });
        closeModal();
        await render();
        Toast('已删除');
      } catch (err) {
        Toast('删除失败');
      }
    });
  }

  // ----- 自动 tick -----
  function startTicking() {
    stopTicking();
    tickHandle = setInterval(async () => {
      if (document.querySelector('.page[data-page="countdowns"]:not(.hidden)')) {
        // 只在倒数日页可见时重新渲染数字
        await render();
      }
    }, 60 * 1000);  // 每分钟
  }

  function stopTicking() {
    if (tickHandle) { clearInterval(tickHandle); tickHandle = null; }
  }

  return { init, render, startTicking, stopTicking };
})();