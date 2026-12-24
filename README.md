# GRaffe MarK

个人日记、待办、项目计时与倒数日的桌面应用，数据完全存放在你自己的电脑上。

## 功能

- **待办事项**：未开始 / 进行中 / 已完成三种状态，支持子任务（可展开/折叠）与拖动排序。
- **工作日记**：按日期记录的 Markdown 日记，支持粘贴图片、自动保存，可导出 `.md` / `.txt` / `.docx`（图片直接内嵌到文档中）。
- **项目与专注计时**：给项目建卡片，计时或倒计时记录专注时长，暂停/恢复/结束，自动统计总时长与每日时长，配热力图查看记录分布；每个项目可挂项目笔记。
- **倒数日**：记录重要日期，自动计算剩余天数。

## 使用方式

### 方式一：直接下载成品（推荐，不需要装任何开发环境）

1. 打开本仓库的 [Releases](../../releases) 页面，下载 `GRaffe-Mark-v1.0.0-win-x64.zip`。
2. 解压整个文件夹（请整个解压，不要只拿出里面的 exe）。
3. 双击 `GRaffe MarK.exe` 即可启动；也可以双击 `start.bat`。

首次运行会自动为你创建一个全新的空数据库，不包含任何他人数据。Windows 若弹出 SmartScreen 提示，点「更多信息 → 仍要运行」（程序未做代码签名，属正常提示）。

### 方式二：从源码运行

需要先安装 [Node.js](https://nodejs.org/)（建议 20 及以上版本）。

```bash
git clone https://github.com/GR4ffe/GRaffe-Mark.git
cd GRaffe-Mark
npm install
npm start
```

## 数据存放与隐私

- 所有数据仅保存在本机 `%APPDATA%\GRaffe MarK\` 目录下（Windows 即 `C:\Users\<你的用户名>\AppData\Roaming\GRaffe MarK\`），核心是 `work-journal.db`（SQLite 数据库）。
- 应用**不联网、不上传任何数据**。日记里粘贴的图片以 base64 形式直接存进这个数据库。
- **这个仓库和 Release 压缩包都不含任何个人数据**：没有任何预置的日记、待办或数据库文件，解压/克隆下来就是全新状态。
- 如果卸载或删除软件，请记得自己备份 `work-journal.db`（软件每次落盘也会在旁边维护一个 `.bak` 备份文件）。
- 方式一（成品）与方式二（源码运行）默认共用同一个 `%APPDATA%\GRaffe MarK\` 目录，两边看到的数据一致。

## 技术栈与结构

- Electron 31 + 纯 HTML/CSS/JavaScript（渲染端无构建步骤）
- [sql.js](https://github.com/sql-js/sql.js)（WASM 版 SQLite，无需编译本地模块），每次写入后整库落盘
- [docx](https://www.npmjs.com/package/docx)（导出 Word 文档）

```
src/
├── main/                  主进程
│   ├── main.js            窗口、IPC 路由、数据目录与生命周期
│   ├── db.js              数据库层（待办/子任务/日记/项目/计时/倒数日）
│   ├── schema.sql         建表脚本（首次启动自动建库）
│   ├── export.js          导出 .md / .txt / .docx
│   └── preload.js         预加载桥接
└── renderer/              界面
    ├── index.html
    ├── scripts/*.js       各功能模块
    └── styles/*.css
```

## License

MIT
