// ============================================================
// Preload: 通过 contextBridge 暴露受控的 API 给渲染进程
// 渲染端只能看到 window.api, 看不到 Node API
// ============================================================

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // 通用
  todayKey: () => ipcRenderer.invoke('app:todayKey'),

  // 关窗前的 flush 握手 (主进程 -> 渲染端 -> 主进程)
  onFlushBeforeClose: (cb) => {
    ipcRenderer.on('app:flush-before-close', cb);
  },
  flushDone: () => ipcRenderer.send('app:flush-done'),

  // Todos
  todos: {
    list:           ()         => ipcRenderer.invoke('todos:list'),
    create:         (payload)  => ipcRenderer.invoke('todos:create', payload),
    start:          (payload)  => ipcRenderer.invoke('todos:start', payload),
    complete:       (payload)  => ipcRenderer.invoke('todos:complete', payload),
    uncomplete:     (payload)  => ipcRenderer.invoke('todos:uncomplete', payload),
    cancelProgress: (payload)  => ipcRenderer.invoke('todos:cancelProgress', payload),
    remove:         (payload)  => ipcRenderer.invoke('todos:remove', payload),
    update:         (payload)  => ipcRenderer.invoke('todos:update', payload),
    reorder:        (payload)  => ipcRenderer.invoke('todos:reorder', payload)
  },

  // Subtasks（todo 子任务）
  subtasks: {
    listByTodo:     (payload)  => ipcRenderer.invoke('subtasks:listByTodo', payload),
    listAll:        ()         => ipcRenderer.invoke('subtasks:listAll'),
    create:         (payload)  => ipcRenderer.invoke('subtasks:create', payload),
    start:          (payload)  => ipcRenderer.invoke('subtasks:start', payload),
    complete:       (payload)  => ipcRenderer.invoke('subtasks:complete', payload),
    uncomplete:     (payload)  => ipcRenderer.invoke('subtasks:uncomplete', payload),
    cancelProgress: (payload)  => ipcRenderer.invoke('subtasks:cancelProgress', payload),
    update:         (payload)  => ipcRenderer.invoke('subtasks:update', payload),
    remove:         (payload)  => ipcRenderer.invoke('subtasks:remove', payload)
  },

  // Diaries
  diaries: {
    getByDate:    (payload) => ipcRenderer.invoke('diary:getByDate', payload),
    save:         (payload) => ipcRenderer.invoke('diary:save', payload),
    listByRange:  (payload) => ipcRenderer.invoke('diary:listByRange', payload),
    listAllDates: ()        => ipcRenderer.invoke('diary:listAllDates')
  },

  // Export
  exportRun:   (payload) => ipcRenderer.invoke('export:run', payload),
  revealFile:  (path)    => ipcRenderer.invoke('export:reveal', { path }),

  // Projects
  projects: {
    list:         (payload) => ipcRenderer.invoke('projects:list', payload),
    get:          (id)      => ipcRenderer.invoke('projects:get', { id }),
    create:       (payload) => ipcRenderer.invoke('projects:create', payload),
    update:       (payload) => ipcRenderer.invoke('projects:update', payload),
    archive:      (payload) => ipcRenderer.invoke('projects:archive', payload),
    remove:       (payload) => ipcRenderer.invoke('projects:remove', payload),
    totalSeconds: (id)      => ipcRenderer.invoke('projects:totalSeconds', { id }),
    stats:        (id)      => ipcRenderer.invoke('projects:stats', { id })
  },

  // Sessions
  sessions: {
    start:         (payload)   => ipcRenderer.invoke('sessions:start', payload),
    get:           (id)        => ipcRenderer.invoke('sessions:get', { id }),
    pause:         (id)        => ipcRenderer.invoke('sessions:pause', { id }),
    resume:        (id)        => ipcRenderer.invoke('sessions:resume', { id }),
    stop:          (id, summary) => ipcRenderer.invoke('sessions:stop', { id, summary }),
    complete:      (id)        => ipcRenderer.invoke('sessions:complete', { id }),
    listActive:    ()          => ipcRenderer.invoke('sessions:listActive'),
    listByProject: (projectId) => ipcRenderer.invoke('sessions:listByProject', { projectId }),
    recentByProject: (projectId, limit) => ipcRenderer.invoke('sessions:recentByProject', { projectId, limit }),
    dailyTotals:   (projectId, options) => ipcRenderer.invoke('sessions:dailyTotals', { projectId, options }),
    update:        (payload)   => ipcRenderer.invoke('sessions:update', payload),
    add:           (payload)   => ipcRenderer.invoke('sessions:add', payload),
    remove:        (id)        => ipcRenderer.invoke('sessions:remove', { id })
  },

  // Project Notes (多页)
  projectNotes: {
    listByProject: (projectId) => ipcRenderer.invoke('projectNotes:listByProject', { projectId }),
    get:           (id)        => ipcRenderer.invoke('projectNotes:get', { id }),
    create:        (payload)   => ipcRenderer.invoke('projectNotes:create', payload),
    update:        (payload)   => ipcRenderer.invoke('projectNotes:update', payload),
    remove:        (id)        => ipcRenderer.invoke('projectNotes:remove', { id })
  },

  // Countdowns
  countdowns: {
    list:    (payload) => ipcRenderer.invoke('countdowns:list', payload),
    get:     (id)      => ipcRenderer.invoke('countdowns:get', { id }),
    create:  (payload) => ipcRenderer.invoke('countdowns:create', payload),
    update:  (payload) => ipcRenderer.invoke('countdowns:update', payload),
    archive: (payload) => ipcRenderer.invoke('countdowns:archive', payload),
    remove:  (payload) => ipcRenderer.invoke('countdowns:remove', payload)
  }
});
