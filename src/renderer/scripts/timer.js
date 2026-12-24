// ============================================================
// 计时器核心
// - 渲染进程 1 秒 tick 一次
// - 实际秒数从 main 进程的 session 记录算 (start_at + accumulated_seconds)
// - 归零检测: elapsed >= planned*60 → 调 sessions.complete
// ============================================================

const Timer = (() => {
  let activeSession = null;  // { id, projectId, plannedMinutes, startAt, accumulated, status }
  let tickerHandle  = null;
  let listeners     = [];    // 每秒收到 tick(state)
  let lastFiredSec  = null;  // 防重复触发归零

  // 监听来自其他页面 / 主进程的事件
  const onUpdate = (cb) => { listeners.push(cb); };

  // 强制刷新 (切回详情页 / 别的页面改完 session 都要调)
  async function refresh() {
    if (!activeSession) return;
    const s = await window.api.sessions.get(activeSession.id);
    if (!s) { stopLocal(); return; }
    activeSession = {
      id: s.id,
      projectId: s.project_id,
      plannedMinutes: s.planned_minutes || 0,
      startAt: s.start_at,
      accumulated: s.accumulated_seconds || 0,
      status: s.status,
      mode: s.mode || 'countdown'
    };
    notify('update');
  }

  function startLocal(session) {
    activeSession = {
      id: session.id,
      projectId: session.project_id,
      plannedMinutes: session.planned_minutes || 0,
      startAt: session.start_at,
      accumulated: session.accumulated_seconds || 0,
      status: session.status,
      mode: session.mode || 'countdown'
    };
    lastFiredSec = null;
    startTicker();
    notify('start');
  }

  function stopLocal() {
    activeSession = null;
    stopTicker();
    notify('stop');
  }

  function getActiveSession() {
    return activeSession;
  }

  function isActive() { return !!activeSession; }
  function isPaused() { return activeSession?.status === 'paused'; }
  function isStopwatch() { return activeSession?.mode === 'stopwatch'; }

  /**
   * 计算当前已经过的实际秒数 (从 main 的字段算, 不在本机另存时间)
   */
  function currentSeconds() {
    if (!activeSession) return 0;
    if (activeSession.status === 'paused') return activeSession.accumulated;
    if (activeSession.status === 'running') {
      const start = parseLocalDt(activeSession.startAt);
      const delta = Math.max(0, Math.floor((Date.now() - start) / 1000));
      return activeSession.accumulated + delta;
    }
    return activeSession.accumulated;
  }

  function plannedSeconds() {
    return (activeSession?.plannedMinutes || 0) * 60;
  }

  function remainingSeconds() {
    // 计时模式没有"剩余", 显示累计
    if (isStopwatch()) return currentSeconds();
    return Math.max(0, plannedSeconds() - currentSeconds());
  }

  function progressRatio() {
    const p = plannedSeconds();
    if (p <= 0) return 0;
    return Math.min(1, currentSeconds() / p);
  }

  function startTicker() {
    stopTicker();
    tickerHandle = setInterval(tickOnce, 1000);
    tickOnce();  // 立即 tick 一次, 不用等满 1 秒
  }

  function stopTicker() {
    if (tickerHandle) {
      clearInterval(tickerHandle);
      tickerHandle = null;
    }
  }

  function tickOnce() {
    if (!activeSession) return;
    notify('tick');

    // 归零检测: 只对 countdown 模式生效
    if (activeSession.status === 'running' && !isStopwatch()) {
      const elapsed = currentSeconds();
      if (elapsed >= plannedSeconds() && plannedSeconds() > 0 && lastFiredSec !== 'complete') {
        lastFiredSec = 'complete';
        // 调主进程标记 completed
        window.api.sessions.complete(activeSession.id).then((s) => {
          activeSession.status = 'completed';
          // 通知: 完成
          listeners.forEach(cb => cb({ type: 'complete', session: s }));
          stopTicker();
        });
      }
    }
  }

  function notify(type) {
    const state = {
      type,
      session: activeSession,
      elapsed: currentSeconds(),
      remaining: remainingSeconds(),
      planned: plannedSeconds(),
      progress: progressRatio(),
      mode: activeSession?.mode || 'countdown'
    };
    listeners.forEach(cb => cb(state));
  }

  /**
   * 把 "2026-06-18 12:34:56" 这种字符串解析成本地时间的 epoch ms
   * (主进程是按本地时区字符串存的, 所以这里直接当本地时间 parse)
   */
  function parseLocalDt(s) {
    if (!s) return Date.now();
    // 替换空格为 T, 让 Date 当本地时间解析
    const iso = s.replace(' ', 'T');
    const t = new Date(iso).getTime();
    return isNaN(t) ? Date.now() : t;
  }

  return {
    startLocal, stopLocal, refresh, onUpdate,
    getActiveSession, isActive, isPaused, isStopwatch,
    // 计算 helper (供 UI 直接调用)
    currentSeconds, plannedSeconds, remainingSeconds, progressRatio,
    parseLocalDt
  };
})();

/**
 * 秒数 → "MM:SS" 或 "HH:MM:SS"
 */
function formatHMS(totalSeconds) {
  totalSeconds = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * 秒数 → 人类可读的 "1小时23分钟" / "23分钟" / "45秒"
 */
function formatHumanCN(seconds) {
  seconds = Math.max(0, Math.floor(seconds));
  if (seconds < 60) return `${seconds}秒`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}分钟`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm > 0 ? `${h}小时${rm}分钟` : `${h}小时`;
}