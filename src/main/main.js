// ============================================================
// Electron 主进程入口
// 职责: 创建窗口、初始化数据库、注册 IPC 处理器
// ============================================================

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs   = require('fs');

const dbApi = require('./db');
const exportApi = require('./export');

// ============================================================
// 一次性数据迁移: 把改名之前老 userData 目录下的数据
// 搬到新名字对应的 %APPDATA%\GRaffe MarK\
// (必须在 app.whenReady 之前调用 setPath)
//
// Electron 默认 userData 路径 = %APPDATA%\<package.json 的 name>
// 历史上可能的候选: work-journal / WorkJournal / graffemark
// ============================================================
(function migrateUserDataIfNeeded() {
  try {
    const appData = app.getPath('appData');
    const newDir = path.join(appData, 'GRaffe MarK');
    const marker  = path.join(newDir, '.migrated-from-old-name');

    // 已经迁移过, 跳过
    if (fs.existsSync(marker)) return;

    // 老路径候选 (按优先级找)
    const candidates = [
      path.join(appData, 'work-journal'),     // npm name 默认 (小写)
      path.join(appData, 'WorkJournal'),       // 老的 productName (大写)
      path.join(appData, 'graffemark'),        // 我刚改的 name (误打误撞)
    ];
    const oldDir = candidates.find(d => {
      try { return fs.existsSync(path.join(d, 'work-journal.db')); }
      catch { return false; }
    });

    if (oldDir) {
      fs.mkdirSync(newDir, { recursive: true });
      let count = 0;
      for (const file of fs.readdirSync(oldDir)) {
        try {
          const src = path.join(oldDir, file);
          const dst = path.join(newDir, file);
          if (fs.statSync(src).isFile()) {
            fs.copyFileSync(src, dst);  // 默认覆盖
            count++;
          }
        } catch (_) {}
      }
      fs.writeFileSync(marker, `migrated from ${oldDir}\nat ${new Date().toISOString()}\n${count} files copied\n`);
      console.log(`[lifecycle] migrated userData (${count} files): ${oldDir} -> ${newDir}`);
    } else {
      // 全新安装, 没老数据
      fs.writeFileSync(marker, `no old data found\nat ${new Date().toISOString()}\n`);
      console.log('[lifecycle] no old userData found, fresh install');
    }
  } catch (e) {
    console.error('[lifecycle] migration failed:', e);
  }
})();

// 把 userData 路径显式设到新名字对应目录
try {
  app.setPath('userData', path.join(app.getPath('appData'), 'GRaffe MarK'));
} catch (e) {
  console.error('[lifecycle] setPath failed:', e);
}

let mainWindow = null;

// [修复 2026-10-26] 关窗保护:
// 原实现 window 'close' 直接销毁窗口, 渲染端还没来得及把
// 正在编辑的日记写回数据库, 内容就丢了。
// 现在: 拦截第一次 close, 先让渲染端 flush 未保存内容, 拿到回执后再真关。
let allowClose = false;
let pendingFinish = null;      // 等待渲染端回执的收尾函数

// [修复] 回执监听只注册一次, 避免用户连点两次 X 时
// 每次 close 都 ipcMain.once 挂一个新监听 (越积越多, 且可能提前消费回执)
ipcMain.on('app:flush-done', () => {
  const fn = pendingFinish;
  pendingFinish = null;
  if (fn) fn();
});

function createWindow() {
  // [修复] 窗口重建时 (macOS activate / 二次开窗) 必须复位, 否则新窗口
  // 会继承上一轮的 allowClose=true, close 拦截直接失效
  allowClose = false;
  pendingFinish = null;

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#ffffff',
    title: 'GRaffe MarK',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false  // preload 需要 require() 的桥接
    }
  });

  mainWindow.removeMenu();   // 隐藏默认菜单栏, 保持极简
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // 关窗前 flush 渲染端的未保存内容 (最多等 1.5s, 超时就放行)
  mainWindow.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    const win = mainWindow;
    if (!win || win.isDestroyed()) return;

    // 已经有一轮 flush 在进行中 (用户连点 X): 不再重复发, 等它完成
    if (pendingFinish) return;

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (pendingFinish === finish) pendingFinish = null;
      allowClose = true;
      // [修复] 渲染端 flush 完成后, 把主进程侧还压在合并窗口里的写盘落掉
      try { dbApi.flushPersist && dbApi.flushPersist(); } catch (_) {}
      if (win && !win.isDestroyed()) win.close();
    };

    try {
      pendingFinish = finish;
      win.webContents.send('app:flush-before-close');
    } catch (_) {
      finish();
      return;
    }
    setTimeout(finish, 1500);   // 兜底: 渲染端无响应也要能关
  });

  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---------- IPC: 通用 ----------
ipcMain.handle('app:todayKey', () => dbApi.todayKey());

// ---------- IPC: Todos ----------
ipcMain.handle('todos:list',    ()             => dbApi.Todo.list());
ipcMain.handle('todos:create',  (_e, payload)  => dbApi.Todo.create(payload));
ipcMain.handle('todos:start',   (_e, payload)  => dbApi.Todo.start(payload));
ipcMain.handle('todos:complete',(_e, payload)  => dbApi.Todo.complete(payload));
ipcMain.handle('todos:uncomplete',(_e, payload)=> dbApi.Todo.uncomplete(payload));
ipcMain.handle('todos:cancelProgress',(_e,p) => dbApi.Todo.cancelProgress(p));
ipcMain.handle('todos:remove',  (_e, payload)  => dbApi.Todo.remove(payload));
ipcMain.handle('todos:update',  (_e, payload)  => dbApi.Todo.update(payload));
ipcMain.handle('todos:reorder', (_e, payload)  => dbApi.Todo.reorder(payload));

// Subtasks（todo 子任务）
ipcMain.handle('subtasks:listByTodo',    (_e, payload) => dbApi.Subtask.listByTodo(payload));
ipcMain.handle('subtasks:listAll',       ()            => dbApi.Subtask.listAll());
ipcMain.handle('subtasks:create',        (_e, payload) => dbApi.Subtask.create(payload));
ipcMain.handle('subtasks:start',         (_e, payload) => dbApi.Subtask.start(payload));
ipcMain.handle('subtasks:complete',      (_e, payload) => dbApi.Subtask.complete(payload));
ipcMain.handle('subtasks:uncomplete',    (_e, payload) => dbApi.Subtask.uncomplete(payload));
ipcMain.handle('subtasks:cancelProgress',(_e, payload) => dbApi.Subtask.cancelProgress(payload));
ipcMain.handle('subtasks:update',        (_e, payload) => dbApi.Subtask.update(payload));
ipcMain.handle('subtasks:remove',        (_e, payload) => dbApi.Subtask.remove(payload));

// ---------- IPC: Diaries ----------
ipcMain.handle('diary:getByDate', (_e, payload) => dbApi.Diary.getByDate(payload));
ipcMain.handle('diary:save',      (_e, payload) => dbApi.Diary.save(payload));
ipcMain.handle('diary:listByRange',(_e, payload)=> dbApi.Diary.listByRange(payload));
ipcMain.handle('diary:listAllDates',()           => dbApi.Diary.listAllDates());

// ---------- IPC: Export ----------
ipcMain.handle('export:run', async (_e, payload) => {
  const { format, startDate, endDate } = payload;
  const rows = dbApi.Diary.listByRange({ startDate, endDate });
  if (!rows.length) {
    return { ok: false, message: '所选范围内没有任何日记' };
  }

  // 让用户选保存位置
  const ext = format; // 'md' | 'txt' | 'docx'
  const defaultName = `日记_${startDate}_${endDate}.${ext}`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: '保存导出文件',
    defaultPath: defaultName,
    filters: [
      { name: format.toUpperCase(), extensions: [ext] }
    ]
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, message: '已取消' };
  }

  try {
    await exportApi.exportToFile({
      format,
      outPath: result.filePath,
      rows
    });
    return { ok: true, path: result.filePath };
  } catch (err) {
    console.error('[export] failed:', err);
    return { ok: false, message: err.message || String(err) };
  }
});

ipcMain.handle('export:reveal', (_e, p) => {
  if (p && p.path) shell.showItemInFolder(p.path);
  return true;
});

// ---------- IPC: Projects ----------
ipcMain.handle('projects:list',      (_e, p)    => dbApi.Project.list(p || {}));
ipcMain.handle('projects:get',       (_e, p)    => dbApi.Project.get(p.id));
ipcMain.handle('projects:create',    (_e, p)    => dbApi.Project.create(p));
ipcMain.handle('projects:update',    (_e, p)    => dbApi.Project.update(p));
ipcMain.handle('projects:archive',   (_e, p)    => dbApi.Project.archive(p));
ipcMain.handle('projects:remove',    (_e, p)    => dbApi.Project.remove(p));
ipcMain.handle('projects:totalSeconds',(_e, p)  => dbApi.Project.totalSeconds(p.id));
ipcMain.handle('projects:stats',     (_e, p)    => dbApi.Session.projectStats(p.id));

// ---------- IPC: Sessions ----------
ipcMain.handle('sessions:start',     (_e, p)    => dbApi.Session.start(p));
ipcMain.handle('sessions:get',       (_e, p)    => dbApi.Session.get(p.id));
ipcMain.handle('sessions:pause',     (_e, p)    => dbApi.Session.pause(p));
ipcMain.handle('sessions:resume',    (_e, p)    => dbApi.Session.resume(p));
ipcMain.handle('sessions:stop',      (_e, p)    => dbApi.Session.stop(p));
ipcMain.handle('sessions:complete',  (_e, p)    => dbApi.Session.complete(p));
ipcMain.handle('sessions:listActive',()          => dbApi.Session.listActive());
ipcMain.handle('sessions:listByProject',(_e, p) => dbApi.Session.listCompletedByProject(p.projectId));
ipcMain.handle('sessions:recentByProject',(_e, p)=> dbApi.Session.recentByProject(p.projectId, p.limit || 10));
ipcMain.handle('sessions:dailyTotals',(_e, p)   => dbApi.Session.dailyTotals(p.projectId, p.options || {}));
ipcMain.handle('sessions:update',      (_e, p)   => dbApi.Session.update(p));
ipcMain.handle('sessions:add',         (_e, p)   => dbApi.Session.add(p));
ipcMain.handle('sessions:remove',      (_e, p)   => dbApi.Session.remove(p));

// ---------- IPC: Project Notes (多页) ----------
ipcMain.handle('projectNotes:listByProject', (_e, p) => dbApi.ProjectNote.listByProject(p.projectId));
ipcMain.handle('projectNotes:get',            (_e, p) => dbApi.ProjectNote.get(p.id));
ipcMain.handle('projectNotes:create',         (_e, p) => dbApi.ProjectNote.create(p));
ipcMain.handle('projectNotes:update',         (_e, p) => dbApi.ProjectNote.update(p));
ipcMain.handle('projectNotes:remove',         (_e, p) => dbApi.ProjectNote.remove(p));

// ---------- IPC: Countdowns ----------
ipcMain.handle('countdowns:list',    (_e, p)    => dbApi.Countdown.list(p || {}));
ipcMain.handle('countdowns:get',     (_e, p)    => dbApi.Countdown.get(p.id));
ipcMain.handle('countdowns:create',  (_e, p)    => dbApi.Countdown.create(p));
ipcMain.handle('countdowns:update',  (_e, p)    => dbApi.Countdown.update(p));
ipcMain.handle('countdowns:archive', (_e, p)    => dbApi.Countdown.archive(p));
ipcMain.handle('countdowns:remove',  (_e, p)    => dbApi.Countdown.remove(p));

// ---------- App lifecycle ----------
// [诊断 2026-10-27] 启动自检: 把"到底加载了哪套代码"写成日志。
// 用于判定 resources\app 是否真的优先于 app.asar 被加载,
// 以及 todos 迁移是否被执行。日志: 用户主目录\gmk-boot.log
function bootDiag(tag) {
  try {
    const os = require('os');
    const logPath = path.join(os.homedir(), 'gmk-boot.log');
    const dbSrc = path.join(__dirname, 'db.js');
    let dbText = '';
    try { dbText = fs.readFileSync(dbSrc, 'utf8'); } catch (e) { dbText = '__READ_FAIL__'; }
    const lines = [];
    lines.push('===== ' + new Date().toISOString() + ' [' + tag + '] =====');
    lines.push('appPath      = ' + app.getAppPath());
    lines.push('__dirname    = ' + __dirname);
    lines.push('resourcesPath= ' + process.resourcesPath);
    lines.push('loadedFromAsar= ' + /app\.asar/i.test(String(app.getAppPath())));
    lines.push('db.js size   = ' + (dbText === '__READ_FAIL__' ? 'READ_FAIL' : Buffer.byteLength(dbText)));
    lines.push('db.js FIX标记= ' + (dbText.includes('严重 bug 修复 2026-10-26')));
    lines.push('db.js 有守卫 = ' + (dbText.indexOf("todoCols.includes('in_progress_at')") !== -1));
    try {
      const st = dbApi.Todo.list({});
      const map = {};
      (st || []).forEach(t => { map[t.status] = (map[t.status] || 0) + 1; });
      lines.push('todos分布    = ' + JSON.stringify(map));
    } catch (e) { lines.push('todos读取失败= ' + e.message); }
    lines.push('');
    fs.appendFileSync(logPath, lines.join(os.EOL) + os.EOL);
    console.log(lines.join('\n'));
  } catch (e) {
    try { console.error('[bootDiag] failed:', e && e.message); } catch (_) {}
  }
}

app.whenReady().then(async () => {
  await dbApi.init(app.getPath('userData'));
  bootDiag('after-init');
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/**
 * 关 app 前: 把所有 running 状态强制转 paused
 * 用户的诉求: "关 app 后停在关闭时的状态"
 */
app.on('before-quit', () => {
  try {
    const n = dbApi.Session.pauseAllRunning();
    if (n > 0) console.log(`[lifecycle] paused ${n} running sessions before quit`);
  } catch (err) {
    console.error('[lifecycle] pauseAllRunning failed:', err);
  }
  // [修复] 退出前强制落盘, 避免 400ms 合并窗口里的改动丢失
  try {
    if (dbApi.flushPersist) dbApi.flushPersist();
  } catch (err) {
    console.error('[lifecycle] flushPersist failed:', err);
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
