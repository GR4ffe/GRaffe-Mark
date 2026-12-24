// ============================================================
// 热力图渲染 (GitHub 风格, 纯 div + CSS)
// 输入: [{ day: 'YYYY-MM-DD', totalSeconds, sessionCount }]
// 输出: 渲染到 .heatmap-grid
// ============================================================

const Heatmap = (() => {

  const MONTH_LABELS = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];

  /**
   * 把秒数映射到 0-4 的强度等级
   * 0 = 0分钟, 1 = 1-30分钟, 2 = 31-60, 3 = 61-120, 4 = 120+
   */
  function levelFor(totalSeconds) {
    const m = totalSeconds / 60;
    if (m <= 0)    return 0;
    if (m <= 30)   return 1;
    if (m <= 60)   return 2;
    if (m <= 120)  return 3;
    return 4;
  }

  /**
   * 渲染整个热力图
   * @param {HTMLElement} container - .heatmap-grid 容器
   * @param {Array} data - 后端返回的 dailyTotals 数组
   * @param {Object} options - { todayKey, weeksBack }
   */
  function render(container, data, options = {}) {
    container.innerHTML = '';
    const today = options.todayKey || todayKey();
    const weeksBack = options.weeksBack || 53;
    const cellW = 15; // 13px cell + 2px gap

    // 把数据转成 Map<day, {total, count}>
    const map = new Map();
    for (const r of data) {
      map.set(r.day, { total: r.totalSeconds, count: r.sessionCount });
    }

    // 计算起始日期: 今天的 weeksBack 周前的周一 (或者周日, 看你习惯)
    // GitHub 用周日作为一周开始, 我们沿用: 周日为一周首列
    const endDate = new Date(today + 'T00:00:00');
    // 找包含今天的那周的周日
    const todayDow = endDate.getDay(); // 0=Sun
    const startDate = new Date(endDate);
    startDate.setDate(startDate.getDate() - todayDow - (weeksBack - 1) * 7);

    // 按周分列
    const monthLabels = []; // 每个月第一次出现的 x 坐标
    let lastMonth = -1;
    let weekIndex = 0;

    const cursor = new Date(startDate);
    while (cursor <= endDate || (cursor.getDay() !== 0)) {
      // 一周 = 7 天
      const week = document.createElement('div');
      week.className = 'heatmap-week';

      for (let d = 0; d < 7; d++) {
        const dayKey = fmtDay(cursor);
        const isFuture = cursor > endDate;

        const cell = document.createElement('div');
        cell.className = 'heatmap-cell';

        if (isFuture) {
          cell.classList.add('future');
        } else {
          const info = map.get(dayKey);
          const total = info?.total || 0;
          cell.classList.add(`l${levelFor(total)}`);
          if (dayKey === today) cell.classList.add('today');
          // tooltip
          cell.title = info && total > 0
            ? `${dayKey} · ${formatHumanCN(total)} · ${info.count} 次`
            : `${dayKey} · 无记录`;
        }

        week.appendChild(cell);

        // 月份标签 (当一周的第一天是月初, 或新月份第一次出现)
        if (d === 0) {
          const m = cursor.getMonth();
          if (m !== lastMonth) {
            monthLabels.push({ x: weekIndex, label: MONTH_LABELS[m] });
            lastMonth = m;
          }
        }

        cursor.setDate(cursor.getDate() + 1);
      }

      container.appendChild(week);
      weekIndex++;
    }

    // 关键: 让月份容器跟 grid 宽度一致, absolute 子元素才有"地"放
    if (options.monthsContainer) {
      const monthsContainer = options.monthsContainer;
      monthsContainer.innerHTML = '';
      // 宽度 = weeksCount * cellW, 减去最后一个 gap 多余 2px
      const totalWidth = weekIndex * cellW - 2;
      monthsContainer.style.width = totalWidth + 'px';

      monthLabels.forEach(({ x, label }) => {
        const span = document.createElement('span');
        span.textContent = label;
        span.style.left = `${x * cellW}px`;
        monthsContainer.appendChild(span);
      });
    }

    // 渲染范围文字
    if (options.rangeLabel) {
      const startStr = fmtDay(startDate);
      const endStr = today;
      options.rangeLabel.textContent = `${startStr} → ${endStr}`;
    }
  }

  function fmtDay(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function todayKey() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  return { render, levelFor };
})();