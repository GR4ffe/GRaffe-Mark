// ============================================================
// 数据库层 (sql.js — 纯 WASM SQLite, 零编译, 跨平台开箱即用)
// 设计: 启动时把 .db 文件读到内存, 每次写操作后整体写回磁盘
//      个人日记场景数据量小, 整体读写完全没问题
// ============================================================

const path  = require('path');
const fs    = require('fs');
const initSqlJs = require('sql.js');

let SQL    = null;   // sql.js 模块
let db     = null;   // 当前 Database 实例
let dbPath = '';

/**
 * 初始化数据库 (在 app.whenReady 后调用, 返回 Promise)
 * @param {string} userDataDir Electron userData 目录
 */
async function init(userDataDir) {
  if (!fs.existsSync(userDataDir)) fs.mkdirSync(userDataDir, { recursive: true });
  dbPath = path.join(userDataDir, 'work-journal.db');

  // sql.js 需要告诉它 wasm 文件在哪里
  // 用 require.resolve('sql.js') 拿到入口文件 (dist/sql-wasm.js), 再回退到 dist/ 目录
  //
  // [修复 2026-10-27] 代码被打进 app.asar 时, 上面的路径会落在 asar 内部
  // (xxx\resources\app.asar\node_modules\sql.js\dist)。虽然 Electron 的 fs
  // 补丁能把 app.asar 内的路径重定向到 app.asar.unpacked, 但 sql.js 是把
  // 这个路径交给 wasm 加载器(不一定走 Electron 的 fs 补丁), 稳妥做法是
  // 显式把路径改成解包目录, 并逐个候选做存在性检查。
  const sqlJsEntry = require.resolve('sql.js');
  const sqlJsDist  = path.dirname(sqlJsEntry);
  const wasmCandidates = [
    path.join(sqlJsDist, 'sql-wasm.wasm')
  ];
  // 若路径里出现 app.asar, 换成 app.asar.unpacked
  if (sqlJsDist.indexOf('app.asar') !== -1) {
    wasmCandidates.push(sqlJsDist.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'));
  }
  // 再兜底几个常见位置
  try {
    const appRoot = path.join(__dirname, '..', '..');
    wasmCandidates.push(path.join(appRoot, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'));
    wasmCandidates.push(path.join(path.dirname(appRoot), 'app.asar.unpacked', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'));
    wasmCandidates.push(path.join(path.dirname(appRoot), 'app', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'));
  } catch (_) {}

  const wasmPath = wasmCandidates.find(p => { try { return fs.existsSync(p); } catch (_) { return false; } });
  if (!wasmPath) {
    console.error('[db] sql-wasm.wasm 未找到, 候选:', wasmCandidates);
  } else {
    console.log('[db] wasm:', wasmPath);
  }
  const wasmDir = wasmPath ? path.dirname(wasmPath) : sqlJsDist;
  SQL = await initSqlJs({
    locateFile: (file) => path.join(wasmDir, file)
  });

  // [修复 2026-10-26] 加入损坏兜底:
  // 主库读不出来 (半截文件 / 断电损坏) 时, 依次尝试 .bak 与 .tmp,
  // 并把坏文件改名保留 (不删), 避免"启动即白屏"无法自救。
  const tryOpen = (p) => {
    if (!fs.existsSync(p)) return null;
    try {
      const fileBuf = fs.readFileSync(p);
      if (!fileBuf.length) return null;
      return new SQL.Database(new Uint8Array(fileBuf));
    } catch (e) {
      console.error('[db] open failed:', p, e.message);
      return null;
    }
  };

  db = tryOpen(dbPath);
  if (!db) {
    const bak = tryOpen(dbPath + '.bak');
    if (bak) {
      // 主库坏了, 用备份顶上, 并立刻把它写成主库
      db = bak;
      try { fs.copyFileSync(dbPath + '.bak', dbPath); } catch (_) {}
      console.warn('[db] recovered from backup:', dbPath + '.bak');
    }
  }
  if (!db) {
    // 主库和备份都不可用: 把现存文件改名留档, 然后新建空库
    try {
      if (fs.existsSync(dbPath)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.renameSync(dbPath, `${dbPath}.corrupt-${stamp}`);
        console.warn('[db] corrupt db kept aside, starting fresh');
      }
    } catch (_) {}
    db = new SQL.Database();
  }

  // 应用 schema
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
  db.exec(schema);

  // 老库兼容: 如果 study_sessions 表缺 mode / summary 列, 补上
  // (sql.js 不支持 IF NOT EXISTS 在 ALTER 里, 用 try/catch 吞掉已存在的错)
  try { db.exec("ALTER TABLE study_sessions ADD COLUMN mode TEXT NOT NULL DEFAULT 'countdown'"); } catch (_) {}
  try { db.exec('ALTER TABLE study_sessions ADD COLUMN summary TEXT DEFAULT NULL'); } catch (_) {}

  // Todo 老库迁移:
  // 旧 schema 是 status 0/1 (0=待办 1=已完成)
  // 新 schema 是 status 0/1/2 (0=待办 1=正在做 2=已完成)
  //
  // [严重 bug 修复 2026-10-26] 原代码每次启动都无条件执行
  //   UPDATE todos SET status = 2 WHERE status = 1
  // 这会把用户所有"正在做"的待办当成旧数据, 在每次重启后
  // 全部改成"已完成"。现在改为: 仅当 todos 表还没有
  // in_progress_at 列时 (= 确认是旧库) 才做一次性迁移。
  try {
    const todoCols = queryAll('PRAGMA table_info(todos)').map(c => c.name);
    if (!todoCols.includes('in_progress_at')) {
      // 旧库: 此处的 status=1 确实是"已完成"
      db.exec('UPDATE todos SET status = 2 WHERE status = 1');
      db.exec('ALTER TABLE todos ADD COLUMN in_progress_at TEXT DEFAULT NULL');
      persist();
      console.log('[db] migrated todos status (old 0/1 -> new 0/1/2)');
    }
  } catch (e) {
    console.error('[db] todos migration failed:', e.message);
  }

  // [拖动排序 2026-11-04] 老库补 sort_order 列, 并按升级前的展示顺序做一次性初始化,
  // 保证用户升级后看到的顺序不变。只在缺列时执行, 不会覆盖用户拖出来的顺序。
  try {
    const cols2 = queryAll('PRAGMA table_info(todos)').map(c => c.name);
    if (!cols2.includes('sort_order')) {
      db.exec('ALTER TABLE todos ADD COLUMN sort_order INTEGER DEFAULT NULL');
      const rows = queryAll(
        `SELECT id, status FROM todos
         ORDER BY CASE status WHEN 1 THEN 0 WHEN 0 THEN 1 WHEN 2 THEN 2 END ASC,
                  COALESCE(completed_at, created_at) DESC,
                  id DESC`
      );
      const seq = {};
      for (const r of rows) {
        seq[r.status] = (seq[r.status] === undefined) ? 0 : seq[r.status] + 1;
        db.run('UPDATE todos SET sort_order = ? WHERE id = ?', [seq[r.status], r.id]);
      }
      persist();
      console.log('[db] migrated todos.sort_order (' + rows.length + ' rows)');
    }
  } catch (e) {
    console.error('[db] todos sort_order migration failed:', e.message);
  }

  // 关键: sql.js 默认不启用外键, 必须手动 PRAGMA
  // (sql.js 里这个 PRAGMA 经常不生效, 所以我们改用手动级联删除)
  try { db.exec('PRAGMA foreign_keys = ON;'); } catch (_) {}

  // 项目笔记迁移: project_notes (一项目一行) -> project_note_pages (一项目多页)
  // 把老数据每条转成一个 page (用内容首行做标题)
  try {
    const oldTable = queryOne(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='project_notes'"
    );
    const newRows = queryOne("SELECT COUNT(*) AS cnt FROM project_note_pages");
    if (oldTable && (!newRows || newRows.cnt === 0)) {
      const now = nowIso();
      const oldRows = queryAll("SELECT * FROM project_notes");
      for (const old of oldRows) {
        if (old.content && old.content.trim()) {
          const firstLine = (old.content.split('\n')[0] || '').trim();
          let title = '';
          if (firstLine.length > 0 && firstLine.length <= 50) {
            // 去掉 markdown heading 标记 (# / ## / ###)
            title = firstLine.replace(/^#+\s*/, '');
          }
          if (!title) title = '默认笔记';
          execWrite(
            `INSERT INTO project_note_pages (project_id, title, content, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?)`,
            [old.project_id, title, old.content, old.updated_at || now, old.updated_at || now]
          );
        }
      }
      db.exec('DROP TABLE project_notes');
      persist();
      console.log('[db] migrated project_notes -> project_note_pages');
    } else if (oldTable) {
      // 新表已有数据, 只清掉老表
      db.exec('DROP TABLE project_notes');
      persist();
    }
  } catch (e) {
    console.error('[db] notes migration failed:', e.message);
  }

  // 笔记双栏 (right_content 列) 迁移: 老库没这列就加上
  try {
    const cols = queryAll("PRAGMA table_info(project_note_pages)");
    const hasRight = cols.some(c => c.name === 'right_content');
    if (!hasRight) {
      db.exec(`ALTER TABLE project_note_pages ADD COLUMN right_content TEXT NOT NULL DEFAULT ''`);
      persist();
      console.log('[db] added right_content column to project_note_pages');
    }
  } catch (e) {
    console.error('[db] right_content migration failed:', e.message);
  }

  persist();
  console.log('[db] initialized at', dbPath);
  return db;
}

/**
 * 把内存里的数据库写回磁盘
 * sql.js 没有自动持久化, 需要我们在每次写操作后手动调用
 *
 * [修复 2026-10-26] 原实现直接 fs.writeFileSync(dbPath, ...) 覆盖原文件。
 * 一旦进程在写入途中被强杀 / 断电, 磁盘上就是一个半截的 .db,
 * 下次启动 new SQL.Database() 会直接抛错, 用户数据全丢。
 * 改为"写临时文件 + 原子 rename"两阶段提交, 并保留一份 .bak。
 */
let lastBackupAt = 0;
const BACKUP_MIN_INTERVAL = 60 * 1000;   // 备份最多每分钟刷新一次

function persist() {
  if (!db || !dbPath) return;
  const data = db.export();                 // Uint8Array
  const buf = Buffer.from(data);

  const tmpPath = dbPath + '.tmp';
  const bakPath = dbPath + '.bak';

  try {
    // 1. 先完整落到临时文件, 并确保真正刷到磁盘
    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeSync(fd, buf, 0, buf.length, 0);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }

    // 2. 旧文件留一份备份
    //    [修复 2026-10-26] 原实现每次写入都 copy 一遍主库。日记里内嵌
    //    base64 图片后库能有几十 MB, 自动保存每 1~2 秒触发一次, 等于
    //    每秒做两次全量磁盘 IO, 表现为打字时明显卡顿。
    //    改为最多每分钟刷新一次备份: 仍保留"可回滚到 1 分钟前"的能力,
    //    但把磁盘写入量减半。
    const now = Date.now();
    if (now - lastBackupAt > BACKUP_MIN_INTERVAL) {
      try {
        if (fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
          fs.copyFileSync(dbPath, bakPath);
          lastBackupAt = now;
        }
      } catch (_) { /* 备份失败不影响主流程 */ }
    }

    // 3. 原子替换 (同一分区内 rename 是原子操作)
    fs.renameSync(tmpPath, dbPath);
  } catch (e) {
    console.error('[db] persist failed:', e);
    // 清理可能残留的临时文件, 避免下次误读
    try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch (_) {}
    throw e;
  }
}

// ============================================================
// 写盘调度
//
// 高频写场景 (日记自动保存 1.2s / 笔记防抖 0.8s) 若每次都全量 export,
// 库一旦被图片撑大, 主进程会被磁盘 IO 卡住。这里做 400ms 合并,
// 同时提供 flushPersist() 供关窗前强制落盘, 不会丢尾巴。
// ============================================================
let persistTimer = null;
let persistPending = false;

/** 合并写盘 (高频写用) */
function persistSoon() {
  persistPending = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (!persistPending) return;
    persistPending = false;
    try { persist(); } catch (e) { console.error('[db] deferred persist failed:', e); }
  }, 400);
}

/** 立即把待写内容落盘 (关窗前 / 结构性变更时调用) */
function flushPersist() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (!persistPending) return;
  persistPending = false;
  persist();
}

// ---------- 内部 helper ----------
/**
 * 执行写操作并持久化
 * 注意: 必须在 db.export() 之前获取 last_insert_rowid(),
 *       因为 export 会把 last_insert_rowid 重置为 0 (sql.js 已知行为)
 * @returns {number|null} INSERT 时的 last_insert_rowid, 其它操作为 null
 */
function execWrite(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  stmt.step();

  // 如果是 INSERT, 在 free/persist 前先取 rowid
  let newId = null;
  if (/^\s*insert\b/i.test(sql)) {
    const q = db.prepare('SELECT last_insert_rowid() AS id');
    if (q.step()) {
      const row = q.getAsObject();
      newId = row.id != null ? Number(row.id) : null;
    }
    q.free();
  }

  stmt.free();
  // [修复] 高频写走合并写盘, 避免每次自动保存都做全量磁盘 IO
  persistSoon();
  return newId;
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows[0] || null;
}

// ---------- 时间工具 ----------
function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function todayKey() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- Todos ----------
// status: 0=待办, 1=正在做, 2=已完成
// [拖动排序 2026-11-04] 取目标分组的下一个"最前"位置
// 状态流转时统一排到目标组最前, 这样行为和原来的时间倒序一致, 且不依赖 NULL 排序
function headSortOrder(status) {
  const r = queryOne('SELECT MIN(sort_order) AS m FROM todos WHERE status = ?', [status]);
  return (r && r.m !== null && r.m !== undefined) ? Number(r.m) - 1 : 0;
}

const Todo = {
  list() {
    return queryAll(`SELECT id, content, status, comment, created_at,
                            completed_at, in_progress_at, sort_order
                     FROM todos
                     -- 排序: 分组固定 (进行中 -> 待办 -> 已完成), 组内:
                     --   拖过的按 sort_order, 没拖过的(sort_order 为 NULL)按时间, 排在拖过的之后
                     ORDER BY
                       CASE status WHEN 1 THEN 0 WHEN 0 THEN 1 WHEN 2 THEN 2 END ASC,
                       COALESCE(sort_order, 2147483647) ASC,
                       COALESCE(completed_at, created_at) DESC,
                       id DESC`);
  },

  create({ content }) {
    // 新建的排在本组最前 (与原行为一致: 最新的在最上)
    const newId = execWrite(
      `INSERT INTO todos (content, status, created_at, sort_order) VALUES (?, 0, ?, ?)`,
      [content.trim(), nowIso(), headSortOrder(0)]
    );
    return Todo.get(newId);
  },

  /**
   * [拖动排序 2026-11-04] 按传入的 id 顺序重写组内 sort_order
   * 只接收同一状态的整组 id, 避免跨组错位
   */
  reorder({ ids }) {
    if (!Array.isArray(ids) || !ids.length) return { ok: false };
    for (let i = 0; i < ids.length; i++) {
      execWrite(`UPDATE todos SET sort_order = ? WHERE id = ?`, [i, Number(ids[i])]);
    }
    // 拖拽是低频操作, 直接落盘: 避免"刚拖完就关窗"被合并写盘吞掉顺序
    persist();
    return { ok: true, count: ids.length };
  },

  /**
   * 标记为"正在做"
   */
  start({ id }) {
    execWrite(
      `UPDATE todos SET status = 1, in_progress_at = ?, sort_order = ? WHERE id = ?`,
      [nowIso(), headSortOrder(1), id]
    );
    return Todo.get(id);
  },

  /**
   * 完成 (从 待办/正在做 都能直接完成)
   */
  complete({ id, comment }) {
    execWrite(
      `UPDATE todos
       SET status = 2, completed_at = ?, comment = ?, in_progress_at = NULL, sort_order = ?
       WHERE id = ?`,
      [nowIso(), comment && comment.trim() ? comment.trim() : null, headSortOrder(2), id]
    );
    return Todo.get(id);
  },

  /**
   * 取消完成 → 回退到"待办"
   */
  uncomplete({ id }) {
    execWrite(
      `UPDATE todos
       SET status = 0, completed_at = NULL, comment = NULL, in_progress_at = NULL, sort_order = ?
       WHERE id = ?`,
      [headSortOrder(0), id]
    );
    return Todo.get(id);
  },

  /**
   * 取消"正在做" → 回退到"待办"
   */
  cancelProgress({ id }) {
    execWrite(
      `UPDATE todos SET status = 0, in_progress_at = NULL, sort_order = ? WHERE id = ?`,
      [headSortOrder(0), id]
    );
    return Todo.get(id);
  },

  remove({ id }) {
    // 手动级联删子任务 (sql.js 里 PRAGMA foreign_keys 不可靠, 沿用本项目既有的手动级联做法)
    try {
      db.exec(`DELETE FROM todo_subtasks WHERE todo_id = ${Number(id)}`);
    } catch (_) {}
    execWrite(`DELETE FROM todos WHERE id = ?`, [id]);
    return { ok: true };
  },

  update({ id, content }) {
    execWrite(`UPDATE todos SET content = ? WHERE id = ?`, [content.trim(), id]);
    return Todo.get(id);
  },

  get(id) {
    return queryOne(`SELECT * FROM todos WHERE id = ?`, [id]);
  }
};

// ---------- Subtasks (挂在 todo 下面的子任务) ----------
// status: 0=未做, 1=进行中, 2=已完成  (跟父任务同一套语义)
const Subtask = {
  listByTodo({ todoId }) {
    return queryAll(
      `SELECT id, todo_id, content, status, created_at, completed_at, in_progress_at, sort_order
       FROM todo_subtasks
       WHERE todo_id = ?
       ORDER BY sort_order ASC, id ASC`,
      [todoId]
    );
  },

  /**
   * 一次拿全部子任务, 按 todo_id 分组。
   * 前端列表渲染只需要这一个查询, 避免每个 todo 都发一次 IPC (N+1)。
   */
  listAll() {
    return queryAll(
      `SELECT id, todo_id, content, status, created_at, completed_at, in_progress_at, sort_order
       FROM todo_subtasks
       ORDER BY todo_id ASC, sort_order ASC, id ASC`
    );
  },

  create({ todoId, content }) {
    const text = (content || '').trim();
    if (!text) throw new Error('子任务内容不能为空');
    const seq = queryOne(
      `SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM todo_subtasks WHERE todo_id = ?`,
      [todoId]
    );
    const newId = execWrite(
      `INSERT INTO todo_subtasks (todo_id, content, status, created_at, sort_order)
       VALUES (?, ?, 0, ?, ?)`,
      [todoId, text, nowIso(), seq ? seq.n : 0]
    );
    return Subtask.get(newId);
  },

  start({ id }) {
    execWrite(
      `UPDATE todo_subtasks SET status = 1, in_progress_at = ? WHERE id = ?`,
      [nowIso(), id]
    );
    return Subtask.get(id);
  },

  complete({ id }) {
    execWrite(
      `UPDATE todo_subtasks
       SET status = 2, completed_at = ?, in_progress_at = NULL
       WHERE id = ?`,
      [nowIso(), id]
    );
    return Subtask.get(id);
  },

  uncomplete({ id }) {
    execWrite(
      `UPDATE todo_subtasks
       SET status = 0, completed_at = NULL, in_progress_at = NULL
       WHERE id = ?`,
      [id]
    );
    return Subtask.get(id);
  },

  cancelProgress({ id }) {
    execWrite(
      `UPDATE todo_subtasks SET status = 0, in_progress_at = NULL WHERE id = ?`,
      [id]
    );
    return Subtask.get(id);
  },

  update({ id, content }) {
    execWrite(`UPDATE todo_subtasks SET content = ? WHERE id = ?`, [content.trim(), id]);
    return Subtask.get(id);
  },

  remove({ id }) {
    execWrite(`DELETE FROM todo_subtasks WHERE id = ?`, [id]);
    return { ok: true };
  },

  get(id) {
    return queryOne(`SELECT * FROM todo_subtasks WHERE id = ?`, [id]);
  }
};

// ---------- Diaries ----------
const Diary = {
  /**
   * 取某一天的日记, 不存在则返回空壳对象
   */
  getByDate({ date }) {
    const row = queryOne(`SELECT * FROM diaries WHERE date = ?`, [date]);
    if (row) return row;
    return {
      date,
      title: '',
      content: '',
      created_at: '',
      updated_at: ''
    };
  },

  /**
   * upsert: 有就更新, 没有就插入
   */
  save({ date, title, content }) {
    const now = nowIso();
    const existing = queryOne(`SELECT date FROM diaries WHERE date = ?`, [date]);
    if (existing) {
      execWrite(
        `UPDATE diaries SET title = ?, content = ?, updated_at = ? WHERE date = ?`,
        [title || '', content || '', now, date]
      );
    } else {
      execWrite(
        `INSERT INTO diaries (date, title, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [date, title || '', content || '', now, now]
      );
    }
    return Diary.getByDate({ date });
  },

  listByRange({ startDate, endDate }) {
    return queryAll(
      `SELECT * FROM diaries WHERE date BETWEEN ? AND ? ORDER BY date ASC`,
      [startDate, endDate]
    );
  },

  /**
   * 返回所有有日记的日期列表 (用于日历高亮 / 统计)
   */
  listAllDates() {
    // 只返回真正有内容的日记 (title 或 content 非空), 防止空日记占用日历标记
    return queryAll(
      `SELECT date FROM diaries
       WHERE title != '' OR content != ''
       ORDER BY date DESC`
    ).map(r => r.date);
  }
};

// ============================================================
// Projects
// ============================================================
const Project = {
  list({ includeArchived = false } = {}) {
    const where = includeArchived ? '' : 'WHERE archived = 0';
    return queryAll(
      `SELECT * FROM projects ${where} ORDER BY archived ASC, id DESC`
    );
  },

  get(id) {
    return queryOne(`SELECT * FROM projects WHERE id = ?`, [id]);
  },

  create({ name, color, description, target_minutes }) {
    const now = nowIso();
    const id = execWrite(
      `INSERT INTO projects (name, color, description, target_minutes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        (name || '').trim() || '未命名项目',
        color || '#2f6feb',
        (description || '').trim(),
        target_minutes || null,
        now, now
      ]
    );
    // (项目笔记改成多页, 首次进笔记页时由前端自动建第一页)
    return Project.get(id);
  },

  update({ id, name, color, description, target_minutes }) {
    const existing = Project.get(id);
    if (!existing) return null;
    execWrite(
      `UPDATE projects
       SET name = ?, color = ?, description = ?, target_minutes = ?, updated_at = ?
       WHERE id = ?`,
      [
        (name ?? existing.name).trim() || '未命名项目',
        color ?? existing.color,
        (description ?? existing.description ?? '').trim(),
        target_minutes !== undefined ? (target_minutes || null) : existing.target_minutes,
        nowIso(),
        id
      ]
    );
    return Project.get(id);
  },

  archive({ id, archived = 1 }) {
    execWrite(`UPDATE projects SET archived = ?, updated_at = ? WHERE id = ?`,
              [archived ? 1 : 0, nowIso(), id]);
    return Project.get(id);
  },

  remove({ id }) {
    // sql.js 里 ON DELETE CASCADE 不可靠, 手动级联
    execWrite(`DELETE FROM study_sessions   WHERE project_id = ?`, [id]);
    execWrite(`DELETE FROM project_note_pages WHERE project_id = ?`, [id]);
    // 老表 project_notes 已被迁移脚本删了, 这里 try/catch 兜个底
    try { execWrite(`DELETE FROM project_notes WHERE project_id = ?`, [id]); } catch (_) {}
    execWrite(`DELETE FROM projects         WHERE id = ?`, [id]);
    return { ok: true };
  },

  /**
   * 计算项目的累计时长(秒) — 只算 completed/stopped
   */
  totalSeconds(id) {
    const row = queryOne(
      `SELECT COALESCE(SUM(actual_seconds), 0) AS total
       FROM study_sessions
       WHERE project_id = ? AND status IN ('completed', 'stopped')`,
      [id]
    );
    return Number(row?.total || 0);
  }
};

// ============================================================
// Study Sessions
// ============================================================
const Session = {
  /**
   * 开始一个新的 session
   * @param {string} mode - 'countdown' | 'stopwatch'
   * @param {number} planned_minutes - 倒计时总长 (stopwatch 时传 0)
   */
  start({ project_id, planned_minutes = 0, mode = 'countdown' }) {
    const now = nowIso();
    const id = execWrite(
      `INSERT INTO study_sessions
       (project_id, start_at, paused_at, accumulated_seconds,
        planned_minutes, status, mode)
       VALUES (?, ?, NULL, 0, ?, 'running', ?)`,
      [project_id, now, planned_minutes || 0, mode]
    );
    return Session.get(id);
  },

  get(id) {
    return queryOne(`SELECT * FROM study_sessions WHERE id = ?`, [id]);
  },

  /**
   * 暂停: 累计本段时长到 accumulated_seconds, 状态改 paused
   */
  pause({ id }) {
    const s = Session.get(id);
    if (!s || s.status !== 'running') return s;
    const now = nowIso();
    const nowDate = new Date(now.replace(' ', 'T'));
    const startDate = new Date(s.start_at.replace(' ', 'T'));
    const delta = Math.max(0, Math.floor((nowDate - startDate) / 1000));
    const newAccum = s.accumulated_seconds + delta;
    execWrite(
      `UPDATE study_sessions
       SET status = 'paused', paused_at = ?, accumulated_seconds = ?
       WHERE id = ?`,
      [now, newAccum, id]
    );
    return Session.get(id);
  },

  /**
   * 恢复: start_at 更新为 now, paused_at 清空
   */
  resume({ id }) {
    const s = Session.get(id);
    if (!s || s.status !== 'paused') return s;
    execWrite(
      `UPDATE study_sessions
       SET status = 'running', start_at = ?, paused_at = NULL
       WHERE id = ?`,
      [nowIso(), id]
    );
    return Session.get(id);
  },

  /**
   * 手动停止 (记入实际秒数 + 可选摘要)
   */
  stop({ id, summary = null }) {
    const s = Session.get(id);
    if (!s) return null;
    const actual = Session._computeActual(s);
    execWrite(
      `UPDATE study_sessions
       SET status = 'stopped', end_at = ?, actual_seconds = ?, summary = ?
       WHERE id = ?`,
      [nowIso(), actual, summary && summary.trim() ? summary.trim() : null, id]
    );
    return Session.get(id);
  },

  /**
   * 自然完成 (倒计时归零时调用)
   * 实际秒数 = 设定分钟数 * 60
   */
  complete({ id }) {
    const s = Session.get(id);
    if (!s) return null;
    const total = s.planned_minutes * 60;
    execWrite(
      `UPDATE study_sessions
       SET status = 'completed', end_at = ?, actual_seconds = ?
       WHERE id = ?`,
      [nowIso(), total, id]
    );
    return Session.get(id);
  },

  /**
   * 计算 running/paused 状态下的"已实际秒数"
   *  - running: accumulated + (now - start_at)
   *  - paused:  accumulated
   *  - completed/stopped: actual_seconds
   */
  _computeActual(s) {
    if (s.status === 'completed' || s.status === 'stopped') return s.actual_seconds || 0;
    if (s.status === 'paused') return s.accumulated_seconds || 0;
    if (s.status === 'running') {
      const start = new Date(s.start_at.replace(' ', 'T'));
      const now   = new Date();
      const delta = Math.max(0, Math.floor((now - start) / 1000));
      return s.accumulated_seconds + delta;
    }
    return 0;
  },

  /**
   * 查询某 project 的所有未结束 session (running/paused), 用于关 app 时暂停
   */
  listActive() {
    return queryAll(
      `SELECT * FROM study_sessions WHERE status IN ('running', 'paused') ORDER BY id ASC`
    );
  },

  /**
   * 把所有 running 强制转 paused (app 退出前调用)
   * 返回被处理的 session 数
   */
  pauseAllRunning() {
    const list = queryAll(
      `SELECT * FROM study_sessions WHERE status = 'running'`
    );
    const now = nowIso();
    const nowDate = new Date(now.replace(' ', 'T'));
    for (const s of list) {
      const start = new Date(s.start_at.replace(' ', 'T'));
      const delta = Math.max(0, Math.floor((nowDate - start) / 1000));
      const newAccum = s.accumulated_seconds + delta;
      execWrite(
        `UPDATE study_sessions
         SET status = 'paused', paused_at = ?, accumulated_seconds = ?
         WHERE id = ?`,
        [now, newAccum, s.id]
      );
    }
    return list.length;
  },

  /**
   * 取一个项目下所有已完成/停止的 session, 按 start_at 升序
   */
  listCompletedByProject(projectId) {
    return queryAll(
      `SELECT * FROM study_sessions
       WHERE project_id = ? AND status IN ('completed', 'stopped')
       ORDER BY start_at ASC`,
      [projectId]
    );
  },

  /**
   * 取一个项目下最近的 N 条 session, 按 start_at DESC, id DESC (同秒内 id 大的在前)
   */
  recentByProject(projectId, limit = 10) {
    return queryAll(
      `SELECT id, project_id, start_at, end_at, planned_minutes,
              actual_seconds, status, mode, summary
       FROM study_sessions
       WHERE project_id = ? AND status IN ('completed', 'stopped')
       ORDER BY start_at DESC, id DESC
       LIMIT ?`,
      [projectId, limit]
    );
  },

  /**
   * 编辑一条已有 session
   * @param {Object} payload - { id, start_at?, actual_seconds?, mode?, summary? }
   */
  update({ id, start_at, actual_seconds, mode, summary }) {
    const existing = Session.get(id);
    if (!existing) return null;
    execWrite(
      `UPDATE study_sessions
       SET start_at = ?,
           actual_seconds = ?,
           mode = ?,
           summary = ?
       WHERE id = ?`,
      [
        start_at ?? existing.start_at,
        actual_seconds != null ? Number(actual_seconds) : existing.actual_seconds,
        mode ?? existing.mode,
        summary !== undefined ? (summary && summary.trim() ? summary.trim() : null) : existing.summary,
        id
      ]
    );
    return Session.get(id);
  },

  /**
   * 手动添加一条 session (不走 start 流程, 直接 created as completed)
   * 用法: 补录忘记计时的学习时段
   * @param {Object} payload - { project_id, start_at, actual_seconds, mode?, summary? }
   */
  add({ project_id, start_at, actual_seconds, mode = 'stopwatch', summary = null }) {
    const id = execWrite(
      `INSERT INTO study_sessions
       (project_id, start_at, paused_at, accumulated_seconds,
        planned_minutes, actual_seconds, end_at, status, mode, summary)
       VALUES (?, ?, NULL, 0, ?, ?, ?, 'completed', ?, ?)`,
      [
        project_id,
        start_at,
        mode === 'countdown' ? Math.round(Number(actual_seconds) / 60) : 0,
        Number(actual_seconds),
        start_at,
        mode,
        summary && summary.trim() ? summary.trim() : null
      ]
    );
    return Session.get(id);
  },

  /**
   * 删除一条 session
   */
  remove({ id }) {
    execWrite(`DELETE FROM study_sessions WHERE id = ?`, [id]);
    return { ok: true };
  },

  /**
   * 热力图用的聚合: 按 start_at 的 YYYY-MM-DD 分组, 累计 actual_seconds
   * 跨夜 session 的归属日 = start_at 的那天
   */
  dailyTotals(projectId, { sinceDate } = {}) {
    const params = [projectId];
    let where = `project_id = ? AND status IN ('completed', 'stopped')`;
    if (sinceDate) {
      where += ` AND start_at >= ?`;
      params.push(sinceDate + ' 00:00:00');
    }
    const rows = queryAll(
      `SELECT substr(start_at, 1, 10) AS day,
              SUM(actual_seconds) AS total_seconds,
              COUNT(*) AS session_count
       FROM study_sessions
       WHERE ${where}
       GROUP BY day
       ORDER BY day ASC`,
      params
    );
    // 转成秒数化对象, 方便渲染
    return rows.map(r => ({
      day: r.day,
      totalSeconds: Number(r.total_seconds || 0),
      sessionCount: Number(r.session_count || 0)
    }));
  },

  /**
   * 项目的统计摘要: 累计秒数 / 连续天数 / 当日秒数 / 最长单日
   */
  projectStats(projectId) {
    const totals = Session.dailyTotals(projectId);
    if (!totals.length) {
      return { totalSeconds: 0, streak: 0, todaySeconds: 0, bestDaySeconds: 0, bestDay: null, days: 0 };
    }
    const totalSeconds = totals.reduce((s, r) => s + r.totalSeconds, 0);

    // 当日 (按本地日期)
    const today = todayKey();
    const todayRow = totals.find(r => r.day === today);
    const todaySeconds = todayRow ? todayRow.totalSeconds : 0;

    // 最长单日
    let bestDay = totals[0], bestDaySeconds = totals[0].totalSeconds;
    for (const r of totals) {
      if (r.totalSeconds > bestDaySeconds) { bestDay = r; bestDaySeconds = r.totalSeconds; }
    }

    // 连续天数 (从今天往回数, 每天 > 0)
    const daySet = new Set(totals.map(r => r.day));
    let streak = 0;
    const cur = new Date();
    while (true) {
      const k = `${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`;
      if (daySet.has(k)) {
        streak++;
        cur.setDate(cur.getDate() - 1);
      } else {
        break;
      }
    }

    return {
      totalSeconds,
      streak,
      todaySeconds,
      bestDaySeconds,
      bestDay: bestDay.day,
      days: totals.length
    };
  }
};

// ============================================================
// Countdowns (D-day countdowns)
// ============================================================
const Countdown = {
  list({ includeArchived = false } = {}) {
    const where = includeArchived ? '' : 'WHERE archived = 0';
    return queryAll(
      `SELECT * FROM countdowns ${where} ORDER BY archived ASC, target_date ASC, id DESC`
    );
  },

  get(id) {
    return queryOne(`SELECT * FROM countdowns WHERE id = ?`, [id]);
  },

  create({ name, target_date, color }) {
    const now = nowIso();
    const id = execWrite(
      `INSERT INTO countdowns (name, target_date, color, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [
        (name || '').trim() || '未命名',
        target_date,
        color || '#2f6feb',
        now, now
      ]
    );
    return Countdown.get(id);
  },

  update({ id, name, target_date, color }) {
    const existing = Countdown.get(id);
    if (!existing) return null;
    execWrite(
      `UPDATE countdowns
       SET name = ?, target_date = ?, color = ?, updated_at = ?
       WHERE id = ?`,
      [
        (name ?? existing.name).trim() || '未命名',
        target_date ?? existing.target_date,
        color ?? existing.color,
        nowIso(),
        id
      ]
    );
    return Countdown.get(id);
  },

  archive({ id, archived = 1 }) {
    execWrite(`UPDATE countdowns SET archived = ?, updated_at = ? WHERE id = ?`,
              [archived ? 1 : 0, nowIso(), id]);
    return Countdown.get(id);
  },

  remove({ id }) {
    execWrite(`DELETE FROM countdowns WHERE id = ?`, [id]);
    return { ok: true };
  }
};

// ============================================================
// Project Notes (一个项目一行, 长期文档)
// ============================================================
const ProjectNote = {
  /**
   * 取一个项目下所有笔记页 (按创建时间排序)
   */
  listByProject(projectId) {
    return queryAll(
      `SELECT id, project_id, title, content, right_content, created_at, updated_at
       FROM project_note_pages
       WHERE project_id = ?
       ORDER BY created_at ASC, id ASC`,
      [projectId]
    );
  },

  /**
   * 取单页
   */
  get(id) {
    return queryOne(
      `SELECT id, project_id, title, content, right_content, created_at, updated_at
       FROM project_note_pages WHERE id = ?`,
      [id]
    );
  },

  /**
   * 新建一页
   */
  create({ project_id, title, content, right_content }) {
    const now = nowIso();
    const id = execWrite(
      `INSERT INTO project_note_pages (project_id, title, content, right_content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [project_id, title || '', content || '', right_content || '', now, now]
    );
    return ProjectNote.get(id);
  },

  /**
   * 编辑一页 (title / content / right_content 三选一或全传)
   */
  update({ id, title, content, right_content }) {
    const existing = ProjectNote.get(id);
    if (!existing) return null;
    execWrite(
      `UPDATE project_note_pages
       SET title = ?, content = ?, right_content = ?, updated_at = ?
       WHERE id = ?`,
      [
        title !== undefined ? title : existing.title,
        content !== undefined ? content : existing.content,
        right_content !== undefined ? right_content : existing.right_content,
        nowIso(),
        id
      ]
    );
    return ProjectNote.get(id);
  },

  /**
   * 删除一页
   */
  remove({ id }) {
    execWrite(`DELETE FROM project_note_pages WHERE id = ?`, [id]);
    return { ok: true };
  }
};

module.exports = { init, flushPersist, Todo, Subtask, Diary, Project, Session, ProjectNote, Countdown, todayKey };
