// ============================================================
// 自定义日期选择器
// - 显示哪天有写内容 (通过 hasContent 回调判断)
// - 月份切换 / 当日高亮 / 选中态
// - 点击外部 / ESC 关闭
// ============================================================

const DatePicker = (() => {
  let currentDate = '';
  let viewYear = 0, viewMonth = 0;   // 0-indexed
  let hasContentFn = null;
  let onChangeCb = null;
  let triggerEl, popupEl, valueEl, titleEl, daysEl, prevBtn, nextBtn;

  function init({ trigger, popup, value, title, days, prev, next, initialDate, hasContent, onChange }) {
    triggerEl = document.querySelector(trigger);
    popupEl   = document.querySelector(popup);
    valueEl   = document.querySelector(value);
    titleEl   = document.querySelector(title);
    daysEl    = document.querySelector(days);
    prevBtn   = document.querySelector(prev);
    nextBtn   = document.querySelector(next);

    currentDate = initialDate || todayKey();
    hasContentFn = hasContent || (() => false);
    onChangeCb = onChange || (() => {});

    const d = new Date(currentDate + 'T00:00:00');
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();

    bindEvents();
    setTriggerText();
    renderDays();
  }

  function bindEvents() {
    triggerEl.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePopup();
    });

    // 点击外部关闭
    document.addEventListener('click', (e) => {
      if (popupEl.classList.contains('hidden')) return;
      if (!popupEl.contains(e.target) && !triggerEl.contains(e.target)) {
        closePopup();
      }
    });

    // ESC 关闭
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !popupEl.classList.contains('hidden')) {
        closePopup();
      }
    });

    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewMonth--;
      if (viewMonth < 0) { viewMonth = 11; viewYear--; }
      renderDays();
    });
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      viewMonth++;
      if (viewMonth > 11) { viewMonth = 0; viewYear++; }
      renderDays();
    });
  }

  function togglePopup() { popupEl.classList.toggle('hidden'); }
  function closePopup()  { popupEl.classList.add('hidden'); }
  function openPopup()   { popupEl.classList.remove('hidden'); }

  function renderDays() {
    titleEl.textContent = `${viewYear} 年 ${viewMonth + 1} 月`;
    daysEl.innerHTML = '';

    const firstDay = new Date(viewYear, viewMonth, 1);
    const startDow = firstDay.getDay(); // 0=Sun
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();

    // 开头 padding
    for (let i = 0; i < startDow; i++) {
      const pad = document.createElement('div');
      pad.className = 'dp-day dp-pad';
      daysEl.appendChild(pad);
    }

    const today = todayKey();
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const cell = document.createElement('div');
      cell.className = 'dp-day';
      cell.textContent = String(d);

      if (dateStr === today)        cell.classList.add('dp-today');
      if (dateStr === currentDate)  cell.classList.add('dp-selected');
      if (hasContentFn(dateStr))    cell.classList.add('dp-has-content');

      cell.addEventListener('click', (e) => {
        e.stopPropagation();
        setDate(dateStr);
        closePopup();
        onChangeCb(dateStr);
      });

      daysEl.appendChild(cell);
    }
  }

  function setDate(dateStr) {
    currentDate = dateStr;
    setTriggerText();
    const d = new Date(dateStr + 'T00:00:00');
    viewYear = d.getFullYear();
    viewMonth = d.getMonth();
    renderDays();
  }

  function getDate() { return currentDate; }

  function setHasContentFn(fn) {
    hasContentFn = fn;
    renderDays();
  }

  function setTriggerText() {
    if (!valueEl) return;
    const d = new Date(currentDate + 'T00:00:00');
    const weekdayCN = ['日','一','二','三','四','五','六'][d.getDay()];
    valueEl.textContent = `${currentDate} 周${weekdayCN}`;
  }

  function todayKey() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function refresh() { renderDays(); }

  return { init, setDate, getDate, setHasContentFn, closePopup, openPopup, refresh };
})();

// 显式挂到 window, 避免被 TDZ 类似的边界场景绊倒 (const 在某些时序下访问可能 throw)
window.DatePicker = DatePicker;