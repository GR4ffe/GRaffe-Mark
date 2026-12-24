// ============================================================
// 应用入口: 左侧导航切换所有页面
// ============================================================

const App = (() => {
  const $navItems = document.querySelectorAll('.nav-item');
  const $pages    = document.querySelectorAll('.page');
  let currentPage = 'todo';

  function showPage(name) {
    currentPage = name;
    $navItems.forEach(n => n.classList.toggle('active', n.dataset.page === name));
    $pages.forEach(p => p.classList.toggle('hidden', p.dataset.page !== name));

    // 项目页 tick 启停
    if (name === 'projects') {
      ProjectsPage.startTicking();
      ProjectsPage.render();
    } else {
      ProjectsPage.stopTicking();
    }

    // 倒数日页 tick 启停
    if (name === 'countdowns') {
      CountdownsPage.startTicking();
      CountdownsPage.render();
    } else {
      CountdownsPage.stopTicking();
    }
  }

  function bindNav() {
    $navItems.forEach(n => {
      n.addEventListener('click', () => showPage(n.dataset.page));
    });

    // 项目详情页的返回按钮
    const backBtn = document.getElementById('project-back');
    if (backBtn) {
      backBtn.addEventListener('click', () => showPage('projects'));
    }
  }

  // [修复] 关窗保护握手: 主进程拦下第一次关闭 -> 渲染端先把未落盘的内容
  // 写完 (日记自动保存队列 + 项目笔记 800ms 防抖) -> 回 ack -> 主进程真正关闭。
  // 不这么做的话, 用户写完最后一句直接点 X, 尾部内容会丢。
  function bindFlushHandshake() {
    if (!window.api || typeof window.api.onFlushBeforeClose !== 'function') return;
    window.api.onFlushBeforeClose(async () => {
      try {
        const jobs = [];
        if (typeof DiaryPage !== 'undefined' && DiaryPage.flushNow) jobs.push(DiaryPage.flushNow());
        if (typeof ProjectDetailPage !== 'undefined' && ProjectDetailPage.flushNow) jobs.push(ProjectDetailPage.flushNow());
        // 单项失败不应阻塞关窗
        await Promise.all(jobs.map(p => Promise.resolve(p).catch(() => null)));
      } catch (err) {
        console.error('[app] flush before close failed:', err);
      } finally {
        if (typeof window.api.flushDone === 'function') window.api.flushDone();
      }
    });
  }

  async function init() {
    bindNav();
    bindFlushHandshake();
    showPage('todo');

    // 初始化所有页面模块
    TodoPage.init();
    await DiaryPage.init();
    ProjectsPage.init();
    CountdownsPage.init();
    await ExportPage.init();
  }

  // 注意: 必须用 return 暴露, 不能在 IIFE 内部写 App.showPage = ...
  // (const 在 TDZ, 访问会抛 ReferenceError 把整个 init 链路都断掉)
  return { init, showPage };
})();

document.addEventListener('DOMContentLoaded', App.init);