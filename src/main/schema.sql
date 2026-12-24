-- ============================================================
-- WorkJournal 数据库初始化脚本
-- 库文件会在首次启动时由 main 进程在 userData 目录下创建
-- ============================================================

-- 待办事项
-- status: 0=待办, 1=正在做, 2=已完成
CREATE TABLE IF NOT EXISTS todos (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  content         TEXT    NOT NULL,
  status          INTEGER NOT NULL DEFAULT 0,
  comment         TEXT    DEFAULT NULL,         -- 完成的简短评语 (可空)
  created_at      TEXT    NOT NULL,             -- ISO 字符串 (本地时区展示)
  completed_at    TEXT    DEFAULT NULL,         -- 完成时间 (可空)
  in_progress_at  TEXT    DEFAULT NULL,         -- 进入"正在做"状态的时间 (可空)
  sort_order      INTEGER DEFAULT NULL          -- [拖动排序 2026-11-04] 组内顺序, NULL = 未手排(按时间)
);

CREATE INDEX IF NOT EXISTS idx_todos_status   ON todos(status);
CREATE INDEX IF NOT EXISTS idx_todos_created  ON todos(created_at);

-- 子任务 (挂在 todos 下面, 三态跟父任务一致)
-- status: 0=未做, 1=进行中, 2=已完成
-- 独立成表而不是给 todos 加 parent_id: todos 现有的查询/排序/统计逻辑完全不用动
CREATE TABLE IF NOT EXISTS todo_subtasks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  todo_id         INTEGER NOT NULL,             -- 父任务 id
  content         TEXT    NOT NULL,
  status          INTEGER NOT NULL DEFAULT 0,   -- 0=未做 1=进行中 2=已完成
  created_at      TEXT    NOT NULL,
  completed_at    TEXT    DEFAULT NULL,
  in_progress_at  TEXT    DEFAULT NULL,
  sort_order      INTEGER NOT NULL DEFAULT 0    -- 手动排序用, 默认按创建先后
);

CREATE INDEX IF NOT EXISTS idx_subtasks_todo ON todo_subtasks(todo_id);

-- 工作日记 (按日期一条)
CREATE TABLE IF NOT EXISTS diaries (
  date         TEXT PRIMARY KEY,             -- YYYY-MM-DD
  title        TEXT    DEFAULT '',
  content      TEXT    NOT NULL DEFAULT '',   -- Markdown 文本 (含 data: URI 图片)
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_diaries_updated ON diaries(updated_at);

-- ============================================================
-- 学习项目
-- ============================================================
CREATE TABLE IF NOT EXISTS projects (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL,
  color           TEXT    DEFAULT '#2f6feb',  -- 卡片 / 热力图配色
  description     TEXT    DEFAULT '',         -- 简短描述 (可空)
  target_minutes  INTEGER DEFAULT NULL,       -- 目标累计时长 (分钟, 可空)
  archived        INTEGER NOT NULL DEFAULT 0, -- 0=正常 1=归档
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_projects_archived ON projects(archived);

-- ============================================================
-- 学习 session (一次倒计时的记录)
-- ============================================================
-- status:
--   running   - 正在跑 (start_at 是当前 run 的开始)
--   paused    - 暂停中 (accumulated_seconds 是已累计; start_at/paused_at 都存)
--   completed - 正常到时结束 (actual_seconds = planned_minutes * 60)
--   stopped   - 用户手动停止 (actual_seconds = 实际跑的)
-- ============================================================
CREATE TABLE IF NOT EXISTS study_sessions (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id           INTEGER NOT NULL,
  start_at             TEXT    NOT NULL,         -- 当前 run 的开始时间 (恢复时更新)
  paused_at            TEXT    DEFAULT NULL,     -- 最近一次暂停的时间
  accumulated_seconds  INTEGER NOT NULL DEFAULT 0, -- 暂停前已累计的秒数
  planned_minutes      INTEGER NOT NULL DEFAULT 0, -- 用户设定的倒计时总长 (0 = 计时模式)
  actual_seconds       INTEGER DEFAULT NULL,     -- 最终实际时长 (completed/stopped 时写入)
  end_at               TEXT    DEFAULT NULL,     -- 结束时间
  status               TEXT    NOT NULL,         -- running/paused/completed/stopped
  mode                 TEXT    NOT NULL DEFAULT 'countdown',  -- countdown | stopwatch
  summary              TEXT    DEFAULT NULL,     -- 计时模式停止时用户填的摘要 (倒计时也可用)
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_project ON study_sessions(project_id);
CREATE INDEX IF NOT EXISTS idx_sessions_status  ON study_sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_start   ON study_sessions(start_at);

-- ============================================================
-- 项目笔记 (一个项目可以有多页, 每页独立标题+内容)
-- 类似日记的多文档结构
-- ============================================================
CREATE TABLE IF NOT EXISTS project_note_pages (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL,
  title         TEXT    NOT NULL DEFAULT '',
  content       TEXT    NOT NULL DEFAULT '',
  right_content TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_note_pages_project ON project_note_pages(project_id);

-- ============================================================
-- 倒数日 (D-day countdowns)
-- target_date 存 YYYY-MM-DD, 解释为当天 00:00 (本地时区)
-- ============================================================
CREATE TABLE IF NOT EXISTS countdowns (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  target_date  TEXT    NOT NULL,                -- YYYY-MM-DD
  color        TEXT    DEFAULT '#2f6feb',
  archived     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_countdowns_archived ON countdowns(archived);