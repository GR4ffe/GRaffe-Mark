// ============================================================
// Markdown 编辑器
// - 工具栏快捷插入 (粗体/斜体/列表/代码/图片/...)
// - 上传 / 粘贴 图片 -> 转 base64 -> 插入 <img src="data:..."/>
//
// [修复 2026-10-26] 详见 修复说明.md
// 1) 原代码在 wrapSelection / prefixLine / insertText 末尾调用
//    updatePreview(), 但该函数整个工程从未定义 -> 每次点工具栏
//    按钮、每次粘贴图片都会抛 ReferenceError, 并被吞成"图片读取失败"。
//    改为 notifyChange() 派发原生 input 事件, 让 dirty 追踪正常工作。
// 2) 图片粘贴原用 for...of 遍历 clipboardData.items; DataTransferItemList
//    在 WHATWG IDL 中只声明了索引 getter, 没有 iterable, 依赖引擎私有
//    实现不可靠。改为按下标遍历 + dataTransfer.files 兜底。
// 3) 文件名可能含 ] ) 等字符, 会截断 ![alt](src), 统一清洗。
// 4) 原"链接"按钮用 window.prompt(), Electron 未实现, 必抛异常。
//    改为内置输入弹窗。
//
// ------------------------------------------------------------
// [第三轮修复 2026-10-26] FIX3-IMG-2026-10-26
// 现象: 从飞书截图 -> 剪贴板 -> 这里 Ctrl+V, 编辑器里出现一长串
//       iVBORw0KGgo... 的字符, 预览区也是一堆字符。
// 根因: 飞书剪贴板没有 kind==='file' 的图片项, 只给了 text/plain,
//       内容是 PNG 的【裸 base64】(不带 data:image 前缀)。
//       旧逻辑 collectImageFiles 收不到文件就 return 放行默认粘贴,
//       于是那串 base64 原样进了 textarea。
// 方案: 1) 粘贴入口再加一道"文本本身是不是图"的判断 (按文件魔数识别),
//          是图就 preventDefault, 解码成文件走正常压缩流程;
//       2) blur 时跑一遍清道夫, 把已经躺进输入框的裸 base64 收回成图片,
//          解不出来就折成一句短提示。
//
// ------------------------------------------------------------
// [第四轮修复 2026-10-26] FIX4-IMG-2026-10-26
// 现象: 第三轮装好后, 从飞书截图 Ctrl+V 仍会出现一长串 iVBORw0KGgo...
//       (只是不再卡死了)。
// 根因: 第三轮的粘贴入口只处理"剪贴板文本【只由】图片片段组成"的情形
//       (looksLikeImageText 内部要求: 去掉图片片段后不能剩任何字)。
//       而剪贴板文本经常不纯净 —— 末尾多一个提示词/引号/文件名行,
//       或多张截图连在一起, 整段就不再"纯图片", 于是 return 放行默认粘贴,
//       base64 原样进 textarea; 之后只能等 blur 自愈, 而自愈失败会把
//       图片折叠成一句提示 —— 图就丢了。
// 方案: 粘贴入口改成两级判断:
//       1) 先试 fromPastedText(纯图片) -> 拦下, 走正常图片插入;
//       2) 否则用 findImageRuns 扫片段, 只要命中就拦下,
//          交给 insertMixedImageText: 图片转图片, 其余文字原样保留。
//       任何路径下裸 base64 都不会进入 textarea。
// ------------------------------------------------------------
// ============================================================

const Editor = (() => {
  const $textarea = document.getElementById('diary-content');
  const $toolbar  = document.querySelector('.editor-toolbar');
  const $hiddenInput = document.getElementById('hidden-image-input');

  // ----- 变更通知 -----
  // 程序化写 textarea.value 不会触发 input 事件,
  // 手动派发一次, 让 diary.js 的 dirty / 预览等逻辑跟上。
  function notifyChange() {
    if (!$textarea) return;
    $textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // ----- 工具栏操作 -----
  function wrapSelection(left, right = left, placeholder = '') {
    const ta = $textarea;
    const start = ta.selectionStart;
    const end   = ta.selectionEnd;
    const sel   = ta.value.slice(start, end) || placeholder;
    const before = ta.value.slice(0, start);
    const after  = ta.value.slice(end);
    ta.value = before + left + sel + right + after;
    const newCursor = start + left.length + sel.length;
    ta.focus();
    ta.setSelectionRange(newCursor, newCursor);
    notifyChange();
  }

  function prefixLine(prefix) {
    const ta = $textarea;
    const start = ta.selectionStart;
    const before = ta.value.slice(0, start);
    const lineStart = before.lastIndexOf('\n') + 1;
    const before2 = ta.value.slice(0, lineStart);
    const after  = ta.value.slice(lineStart);
    ta.value = before2 + prefix + after;
    ta.focus();
    const newPos = start + prefix.length;
    ta.setSelectionRange(newPos, newPos);
    notifyChange();
  }

  function insertText(text) {
    const ta = $textarea;
    const start = ta.selectionStart;
    const end   = ta.selectionEnd;
    ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
    ta.focus();
    const newPos = start + text.length;
    ta.setSelectionRange(newPos, newPos);
    notifyChange();
  }

  // ----- 图片处理 -----
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload  = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  /** 清洗 alt 文本, 去掉会破坏 ![alt](src) 语法的字符 */
  function safeAltName(name) {
    const s = String(name || '')
      .replace(/[[\]()]/g, '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim();
    return s || 'image';
  }

  /**
   * [第三轮修复] 清道夫: 把已经躺在输入框里的裸 base64 收回成图片。
   *
   * 场景: 旧版本放行了默认粘贴, 那串 iVBORw0KGgo... 已经进了 textarea。
   * 光靠"以后不再粘进来"不够 —— 这串东西留在库里, 每次打开这一天的
   * 日记都要重新排版一次。所以这里做一次原地修复:
   *   1. 能解码成图片 -> 换成正常的 ![图片](dataUrl) (仍走压缩)
   *   2. 解不出来   -> 换成一句短提示, 至少别让几百 KB 的乱码留在正文里
   * 只在失焦 / 变更时触发, 不在打字过程中动用户的内容。
   */
  let scrubbing = false;

  async function scrubBareBase64(ta) {
    if (!ta || scrubbing) return;
    const val = ta.value;
    if (!val || val.length < 260) return;
    if (val.indexOf('iVBORw0KGgo') < 0 && val.indexOf('/9j/') < 0 &&
        val.indexOf('R0lGOD') < 0 && val.indexOf('UklGR') < 0) return;

    // 用共享的行级扫描, 不用含 \s 的通配正则 —— \s 会跨行吞掉后续正文
    const hits = ImageUtil.findImageRuns(val);
    if (!hits.length) return;

    scrubbing = true;
    let fixed = 0;
    let lost  = 0;
    let next  = val;
    try {
      // 从后往前替换, 前面替换不会影响后面已经算好的下标
      for (let i = hits.length - 1; i >= 0; i--) {
        const h = hits[i];
        const got = ImageUtil.fromPastedText(h.raw);
        if (got && got.file) {
          try {
            const r = await ImageUtil.prepare(got.file);
            next = next.slice(0, h.start) +
                   '\n![' + safeAltName('图片') + '](' + r.dataUrl + ')\n' +
                   next.slice(h.end);
            fixed++;
            continue;
          } catch (err) {
            console.warn('[editor] scrub prepare failed:', err);
          }
        }
        next = next.slice(0, h.start) + '［图片数据未能解析，已折叠］' + next.slice(h.end);
        lost++;
      }
      if (next !== val) {
        const s = ta.selectionStart;
        ta.value = next;
        try { ta.setSelectionRange(Math.min(s, next.length), Math.min(s, next.length)); } catch (_) {}
        notifyChange();
      }
    } finally {
      scrubbing = false;
    }
    if (fixed || lost) {
      Toast(
        fixed && !lost ? `已把 ${fixed} 处图片乱码还原成图片` :
        (!fixed && lost ? `已折叠 ${lost} 处无法解析的图片数据` :
         `已还原 ${fixed} 张图片，折叠 ${lost} 处乱码`),
        3000
      );
    }
  }

  /**
   * [第四轮修复] 把"一段正文 + 内嵌裸 base64 图片"的粘贴内容一次性落进编辑器:
   *   - 每个图片片段解码成正常图片(走压缩)
   *   - 片段之外的文字原样保留
   * 保证任何情况下裸 base64 都不会进入 textarea。
   */
  async function insertMixedImageText(txt, runs) {
    let out = '';
    let cur = 0;
    let okCount = 0, failCount = 0;
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i];
      out += txt.slice(cur, r.start);
      cur = r.end;
      const got = ImageUtil.fromPastedText(r.raw);
      if (got && got.file) {
        try {
          const pr = await ImageUtil.prepare(got.file);
          out += '\n![' + safeAltName('图片' + (i + 1)) + '](' + pr.dataUrl + ')\n';
          okCount++;
          continue;
        } catch (err) {
          console.warn('[editor] mixed image prepare failed:', err);
        }
      }
      out += '\n［图片数据未能解析，已折叠。请删除后重新粘贴］\n';
      failCount++;
    }
    out += txt.slice(cur);
    insertText(out);

    if (okCount && !failCount) Toast(`已插入 ${okCount} 张图片`);
    else if (!okCount && failCount) Toast(`有 ${failCount} 处图片无法解析，已折叠占位`, 3200);
    else if (okCount && failCount) Toast(`已插入 ${okCount} 张图片，${failCount} 处无法解析已折叠`, 3200);
  }

  async function handleImageFile(file) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) {
      Toast('请选择图片文件');
      return;
    }
    try {
      // [修复] 统一走 ImageUtil: 压到 ~100KB 再内嵌。
      // 这不只是省空间 —— 图片是以超长 base64 写进 <textarea> 的,
      // 一个没有断行机会的百万字符"单词"会让 Chromium 排版线程卡死,
      // 也就是"粘完图界面就动不了"。体积必须压在安全线以内。
      const r = await ImageUtil.prepare(file);
      insertText(`\n![${safeAltName(file.name)}](${r.dataUrl})\n`);
      if (r.oversize) {
        Toast(`图片已尽量压缩 (${ImageUtil.humanSize(r.fromBytes)} → ${ImageUtil.humanSize(r.toBytes)}), 仍偏大, 编辑时可能略有卡顿`);
      } else {
        Toast(r.compressed
          ? `已插入图片 (压缩 ${ImageUtil.humanSize(r.fromBytes)} → ${ImageUtil.humanSize(r.toBytes)})`
          : '已插入图片');
      }
    } catch (err) {
      console.error('[editor] image insert failed:', err);
      Toast(err && err.message ? err.message : '图片读取失败');
    }
  }

  /**
   * 从 DataTransfer 收集图片文件
   * 同时兼容: 截图工具复制 (items 中 kind=file)、
   *          浏览器右键复制图片、拖拽文件 (files)
   */
  function collectImageFiles(dt) {
    const out = [];
    if (!dt) return out;

    const items = dt.items;
    if (items) {
      // 不用 for...of: DataTransferItemList 规范里只有索引 getter
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it) continue;
        if (it.kind === 'file' && it.type && it.type.indexOf('image/') === 0) {
          const f = it.getAsFile();
          if (f) out.push(f);
        }
      }
    }

    if (!out.length && dt.files) {
      for (let i = 0; i < dt.files.length; i++) {
        const f = dt.files[i];
        if (f && f.type && f.type.indexOf('image/') === 0) out.push(f);
      }
    }
    return out;
  }

  // ----- 工具栏按钮映射 -----
  const ACTIONS = {
    bold:      () => wrapSelection('**', '**', '粗体'),
    italic:    () => wrapSelection('*', '*', '斜体'),
    strike:    () => wrapSelection('~~', '~~', '删除'),
    h1:        () => prefixLine('# '),
    h2:        () => prefixLine('## '),
    h3:        () => prefixLine('### '),
    ul:        () => prefixLine('- '),
    ol:        () => prefixLine('1. '),
    quote:     () => prefixLine('> '),
    code:      () => wrapSelection('`', '`', 'code'),
    codeblock: () => wrapSelection('\n```\n', '\n```\n', 'code'),
    link:      async () => {
      // Electron 不支持 window.prompt, 用内置弹窗
      const url = await Prompt.ask({
        title: '插入链接',
        placeholder: 'https://...',
        value: 'https://'
      });
      if (!url) return;
      wrapSelection('[', `](${url})`, '链接文字');
    },
    image:     () => $hiddenInput.click(),
    divider:   () => insertText('\n\n---\n\n'),
    now:       () => {
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      insertText(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
    }
  };

  function bindToolbar() {
    $toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-md]');
      if (!btn) return;
      const action = btn.dataset.md;
      ACTIONS[action] && ACTIONS[action]();
    });

    $hiddenInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await handleImageFile(file);
      e.target.value = '';
    });

    // 粘贴图片
    // [第三轮修复] 飞书/QQ/微信的截图剪贴板往往【没有 kind==='file' 项】,
    // 只有一个 text/plain, 内容是 PNG 的裸 base64 (不带 data:image 前缀)。
    // 旧逻辑 collectImageFiles 收不到文件就 return, 放行默认粘贴,
    // 于是那串 base64 原样进了 textarea —— 这就是"粘贴后出现一堆字符"。
    $textarea.addEventListener('paste', async (e) => {
      if (!e.clipboardData) return;

      const files = collectImageFiles(e.clipboardData);
      if (files.length) {
        e.preventDefault();
        for (const f of files) await handleImageFile(f);
        return;
      }

      // 没有图片文件, 再判断"文本本身是不是一张图"
      const txt = e.clipboardData.getData('text/plain') || '';
      if (!txt) return;

      // [第四轮修复] 先试"整段就是一张图"(最常见的纯截图粘贴)
      const got = ImageUtil.fromPastedText(txt);
      if (got) {
        // 确实是纯图片文本 —— 无论成败都必须拦下, 不许原文落进输入框
        e.preventDefault();
        if (got.error) { Toast(got.error, 3200); return; }
        await handleImageFile(got.file);
        return;
      }

// [第四轮修复] 关键补漏: 剪贴板文本常常"不纯净" —— 比如末尾跟着提示词/
      // 引号/文件名行, 或者连着两张截图。这时 parseImageText 会因为"还夹着
      // 别的文字"返回 null, 若就此放行, base64 会原样进输入框, 只能等失焦
      // 自愈, 而自愈失败时图片会被折叠掉 —— 等于图丢了。
      // 这里改成: 只要扫到图片片段就拦下, 图片转图、其余文字原样保留。
      const runs = ImageUtil.findImageRuns(txt);
      if (!runs.length) return;   // 纯普通文本, 保持默认行为

      e.preventDefault();
      await insertMixedImageText(txt, runs);
    });

    // [第三轮修复] 兜底: 万一那串 base64 已经躺进了输入框 (旧版本粘过,
    // 或从别处复制进来), 在失焦 / 切换预览时统一折叠成提示, 不让它
    // 带着几 MB 的空格继续参与排版和自动保存。
    $textarea.addEventListener('blur', () => scrubBareBase64($textarea));
    $textarea.addEventListener('change', () => scrubBareBase64($textarea));

    // 拖拽图片
    $textarea.addEventListener('dragover', (e) => {
      const dt = e.dataTransfer;
      if (dt && dt.types && Array.prototype.indexOf.call(dt.types, 'Files') !== -1) {
        e.preventDefault();
        dt.dropEffect = 'copy';
      }
    });
    $textarea.addEventListener('drop', async (e) => {
      const files = collectImageFiles(e.dataTransfer);
      if (!files.length) return;
      e.preventDefault();
      for (const f of files) await handleImageFile(f);
    });

    // 快捷键: Ctrl/Cmd+B / I, Ctrl/Cmd+Shift+T
    $textarea.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === 'b' || e.key === 'B') { e.preventDefault(); ACTIONS.bold(); }
      if (e.key === 'i' || e.key === 'I') { e.preventDefault(); ACTIONS.italic(); }
      if (e.shiftKey && (e.key === 't' || e.key === 'T')) { e.preventDefault(); ACTIONS.now(); }
    });
  }

  function getValue()  { return $textarea.value; }
  function setValue(v) { $textarea.value = v || ''; }
  function focus()     { $textarea.focus(); }

  function init() {
    bindToolbar();
  }

  return { init, getValue, setValue, focus };
})();