// ============================================================
// 共享工具: Toast、Modal、通用 helper
// ============================================================

const Toast = (() => {
  const el = document.getElementById('toast');
  let timer = null;
  return function show(msg, duration = 1800) {
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(timer);
    timer = setTimeout(() => el.classList.add('hidden'), duration);
  };
})();

const Modal = (() => {
  const root      = document.getElementById('modal-root');
  const titleEl   = document.getElementById('modal-title');
  const descEl    = document.getElementById('modal-desc');
  const bodyEl    = document.getElementById('modal-body');
  const commentEl = document.getElementById('modal-comment');
  const okBtn     = document.getElementById('modal-ok');
  const cancelBtn = document.getElementById('modal-cancel');

  // 缓存上一次显示, 关闭时恢复回原始 (含 textarea value)
  let _prev = null;

  function open({
    title = '',
    desc = '',
    defaultComment = '',
    onOk,
    bodyHtml = null,         // 如果提供了, 用自定义 body 取代 textarea
    confirmText = null,      // 自定义按钮文字 (null = 用回原始)
    cancelText = null,
    onMount = null           // 第一次挂载后回调 (root) => void
  }) {
    if (!_prev) {
      _prev = {
        title: titleEl.textContent,
        desc: descEl.textContent,
        comment: commentEl.value,
        commentDisplay: getComputedStyle(commentEl).display,
        bodyDisplay: getComputedStyle(bodyEl).display,
        okText: okBtn.textContent,
        cancelText: cancelBtn.textContent
      };
    }
    titleEl.textContent = title;
    descEl.textContent  = desc;
    okBtn.textContent = confirmText || _prev.okText;
    cancelBtn.textContent = cancelText || _prev.cancelText;

    if (bodyHtml !== null) {
      bodyEl.innerHTML = bodyHtml;
      bodyEl.classList.remove('hidden');
      commentEl.style.display = 'none';
    } else {
      bodyEl.classList.add('hidden');
      bodyEl.innerHTML = '';
      commentEl.style.display = '';
      commentEl.value = defaultComment;
    }

    root.classList.remove('hidden');
    setTimeout(() => {
      // 优先 focus body 里的第一个 input
      const first = bodyEl.querySelector('input,textarea,select,button');
      if (first && bodyEl.classList.contains('hidden') === false) {
        first.focus();
      } else {
        commentEl.focus();
      }
      if (onMount) onMount(root);
    }, 50);

    const cleanup = () => {
      root.classList.add('hidden');
      // 还原 DOM/样式, 避免污染下次
      bodyEl.classList.add('hidden');
      bodyEl.innerHTML = '';
      commentEl.style.display = '';
      commentEl.value = _prev.comment;
      okBtn.textContent = _prev.okText;
      cancelBtn.textContent = _prev.cancelText;
      _prev = null;
      okBtn.onclick = null;
      cancelBtn.onclick = null;
    };
    okBtn.onclick = async () => {
      // 如果 onOk 返回 false, 不关闭
      let res = true;
      try {
        if (bodyHtml !== null) {
          res = await (onOk ? onOk(root) : true);
        } else {
          const v = commentEl.value;
          res = await (onOk ? onOk(v, root) : true);
        }
      } catch (err) {
        console.error('Modal onOk error', err);
        res = false;
      }
      if (res !== false) cleanup();
      else { /* 保留 modal, 让用户继续编辑 / 重试 */ }
    };
    cancelBtn.onclick = cleanup;
  }

  function close() {
    root.classList.add('hidden');
  }

  return { open, close };
})();

/**
 * Prompt —— 替代 window.prompt
 * Electron 从未实现 prompt(), 调用会直接抛
 * "prompt() is and will not be supported", 所以统一走这个 Modal 封装。
 * @returns {Promise<string|null>} 确认返回输入值(可能为空串), 取消返回 null
 */
const Prompt = (() => {
  const root    = document.getElementById('modal-root');
  const titleEl = document.getElementById('modal-title');
  const descEl  = document.getElementById('modal-desc');
  const bodyEl  = document.getElementById('modal-body');
  const okBtn   = document.getElementById('modal-ok');
  const cancelEl= document.getElementById('modal-cancel');

  function ask({ title = '', desc = '', placeholder = '', value = '', confirmText = '确定' } = {}) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        root.classList.add('hidden');
        okBtn.onclick = null;
        cancelEl.onclick = null;
        bodyEl.innerHTML = '';
        bodyEl.classList.add('hidden');
        // 还原 Modal 的默认语义
        titleEl.textContent = '完成任务';
        descEl.textContent = '';
        okBtn.textContent = '完成';
        cancelEl.textContent = '取消';
        resolve(v);
      };

      titleEl.textContent = title;
      descEl.textContent = desc;
      okBtn.textContent = confirmText;
      cancelEl.textContent = '取消';
      bodyEl.classList.remove('hidden');
      bodyEl.innerHTML = '<input type="text" class="modal-input" id="prompt-input" />';

      root.classList.remove('hidden');
      setTimeout(() => {
        const inp = document.getElementById('prompt-input');
        if (!inp) return;
        inp.value = value;
        inp.placeholder = placeholder;
        inp.focus();
        inp.select();
        inp.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); finish(inp.value.trim()); }
          if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
        });
      }, 30);

      okBtn.onclick = () => {
        const inp = document.getElementById('prompt-input');
        finish(inp ? inp.value.trim() : '');
      };
      cancelEl.onclick = () => finish(null);
    });
  }

  return { ask };
})();

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// ============================================================
// 图片处理: 读文件 -> 压缩到目标体积 -> data URL
//
// [第二轮修复 2026-10-26] 旧版只做"长边>1600 或 >700KB 才压一次",
// FIX2-IMG-2026-10-26  (安装脚本用它做 ASCII 版本校验, 勿删)
// 压完往往还有 1~2MB。而图片是以 ![alt](data:...base64,...) 的形式
// 直接写进 <textarea> 的 —— textarea 里的内容是一个没有空格、没有
// 换行机会的超长"单词", Chromium 要为它算断行位置、构建文本 run,
// 几百万字符会把主线程钉死, 表现就是"一堆看不懂的字符 + 整个界面卡住"。
//
// 所以压缩目标不是"小一点", 而是"小到放进输入框也不卡":
//   目标 <= 100KB 原始字节 (base64 约 137KB)。
// 做法是先从 0.82 质量开始, 超了就降质量, 降到 0.45 还超就缩边长,
// 直到达标或没有继续压缩的空间。
//
// 另外 sql.js 每次写盘都是"整库 export + 覆盖写", 图片越大, 之后
// 每一次自动保存就越慢。控制在 100KB 也让数据库增长可控。
// ============================================================
const ImageUtil = (() => {
  const MAX_EDGE   = 1400;              // 长边像素上限
  const TARGET     = 100 * 1024;        // 目标原始字节数 (base64 约 137KB)
  const SOFT_BYTES = 60 * 1024;         // 低于这个且边长不超标 -> 直接用原图
  const HARD_BYTES = 12 * 1024 * 1024;  // 硬上限, 超过直接拒绝

  /** data URL 的实际字节数 (base64 长度 * 0.75) */
  function dataUrlBytes(u) {
    if (!u) return 0;
    const i = String(u).indexOf(',');
    if (i < 0) return 0;
    return Math.round((u.length - i - 1) * 0.75);
  }

  function readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload  = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  function loadImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload  = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = dataUrl;
    });
  }

  function canvasToDataUrl(canvas, mime, quality) {
    try {
      return canvas.toDataURL(mime, quality);
    } catch (_) {
      return null;
    }
  }

  /**
   * 把图片压到 TARGET 以内。
   * 对（质量 0.82→0.45）×（边长 MAX_EDGE→逐次 ×0.75，最多 4 轮）做网格搜索，
   * 取第一个 <= TARGET 的结果；全都超就取最小那个并告知用户。
   * @returns {Promise<{dataUrl:string, compressed:boolean, fromBytes:number, toBytes:number}>}
   */
  async function prepare(file) {
    if (!file || !file.type || file.type.indexOf('image/') !== 0) {
      throw new Error('不是图片文件');
    }
    if (file.size > HARD_BYTES) {
      throw new Error('图片超过 ' + Math.round(HARD_BYTES / 1024 / 1024) + 'MB, 请先裁剪');
    }

    const raw = await readAsDataURL(file);
    if (!raw || String(raw).indexOf('data:') !== 0) {
      throw new Error('读取结果不是 data URL');
    }

    // GIF 压缩会丢动画, SVG 是矢量无需重采样 —— 但体积必须受控,
    // 否则一张大 GIF 同样会把输入框卡死。
    const isGif = file.type === 'image/gif';
    const isSvg = file.type === 'image/svg+xml';
    if (isGif || isSvg) {
      if (file.size > TARGET * 2) {
        throw new Error(
          (isGif ? 'GIF 动图' : 'SVG 图片') + '体积 ' + humanSize(file.size) +
          ', 超过 ' + humanSize(TARGET * 2) + ' 上限且无法安全压缩, 请先裁剪'
        );
      }
      return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
    }

    let img;
    try { img = await loadImage(raw); } catch (_) {
      // 解不出来 (损坏或浏览器不支持的格式) —— 原样返回, 交由用户判断
      return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
    }
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) {
      return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
    }

    const longEdge = Math.max(w, h);

    // 已经足够小, 且尺寸不夸张 -> 直接用原图, 不做无谓的有损转换
    if (file.size <= SOFT_BYTES && longEdge <= MAX_EDGE) {
      return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
    }

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      // 拿不到 2d 上下文 (极罕见) —— 原图超过 TARGET 就拒绝, 别把卡死放进去
      if (file.size > TARGET * 2) {
        throw new Error('图片体积 ' + humanSize(file.size) + ' 且无法压缩, 请先裁剪');
      }
      return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
    }

    // 透明背景的 PNG 压成 JPEG 会变黑底, 这些格式保留 PNG
    const keepPng = file.type === 'image/png' || file.type === 'image/webp';
    const mime = keepPng ? 'image/png' : 'image/jpeg';

    let best = null;        // { url, bytes }
    let edge = Math.min(longEdge, MAX_EDGE);
    const qualities = keepPng ? [null] : [0.82, 0.72, 0.62, 0.52, 0.45];

    for (let round = 0; round < 4; round++) {
      const scale = Math.min(1, edge / longEdge);
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));

      canvas.width = tw;
      canvas.height = th;
      ctx.clearRect(0, 0, tw, th);
      if (!keepPng) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, tw, th);
      }
      ctx.drawImage(img, 0, 0, tw, th);

      for (const q of qualities) {
        const url = canvasToDataUrl(canvas, mime, q);
        if (!url) continue;
        const bytes = dataUrlBytes(url);
        if (!best || bytes < best.bytes) best = { url, bytes };
        if (bytes <= TARGET) {
          return { dataUrl: url, compressed: true, fromBytes: file.size, toBytes: bytes };
        }
      }

      // PNG 压不下去也试试 JPEG (照片类 PNG 转 JPEG 往往小一个数量级)
      if (keepPng) {
        const jp = canvasToDataUrl(canvas, 'image/jpeg', 0.72);
        if (jp) {
          const jb = dataUrlBytes(jp);
          if (!best || jb < best.bytes) best = { url: jp, bytes: jb };
          if (jb <= TARGET) {
            return { dataUrl: jp, compressed: true, fromBytes: file.size, toBytes: jb };
          }
        }
      }

      edge = Math.round(edge * 0.75);
      if (edge < 240) break;     // 再缩就看不清了, 收手
    }

    // 压到极限仍超标: 取最优结果, 但明确告知, 不静默塞进去
    if (best && best.bytes < file.size) {
      return {
        dataUrl: best.url,
        compressed: true,
        fromBytes: file.size,
        toBytes: best.bytes,
        oversize: best.bytes > TARGET
      };
    }
    return { dataUrl: raw, compressed: false, fromBytes: file.size, toBytes: file.size };
  }

  function humanSize(bytes) {
    if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB';
    return Math.max(1, Math.round(bytes / 1024)) + 'KB';
  }

  // ============================================================
  // 从"纯文本"里救回图片
  // FIX3-IMG-2026-10-26  (安装脚本用它做 ASCII 版本校验, 勿删)
  //
  // 现象(用户实测): 在飞书里截图 -> 剪贴板 -> 在日记里 Ctrl+V,
  //   编辑器里出现一长串 iVBORw0KGgo... 的字符, 预览区也是一堆字符。
  //
  // 根因: 飞书截图的剪贴板里【没有 kind==='file' 的图片项】,
  //   只提供了 text/plain, 内容是 PNG 的裸 base64 —— 注意它【不带】
  //   "data:image/png;base64," 前缀。原来的粘贴逻辑只认 ClipboardItem
  //   里的文件, 收集不到就直接 return 放行浏览器默认粘贴, 于是这串
  //   base64 被原样写进了 <textarea>。
  //
  // 所以粘贴入口不能只看 "有没有图片文件", 还要看 "文本本身是不是图"。
  // 分辨办法是最可靠的那一种: 看 base64 开头的文件魔数。
  //   PNG  \x89PNG\r\n\x1a\n -> iVBORw0KGgo
  //   JPEG \xFF\xD8\xFF       -> /9j/
  //   GIF  "GIF87a"/"GIF89a"  -> R0lGOD
  //   WEBP "RIFF....WEBP"     -> UklGR
  // ============================================================
  const BARE_MAGIC = [
    { head: 'iVBORw0KGgo', mime: 'image/png',  ext: 'png'  },
    { head: '/9j/',        mime: 'image/jpeg', ext: 'jpg'  },
    { head: 'R0lGOD',      mime: 'image/gif',  ext: 'gif'  },
    { head: 'UklGR',       mime: 'image/webp', ext: 'webp' }
  ];
  const TEXT_MIME_RE = /^data:(image\/[a-z0-9.+-]+);base64,/i;
  const MIN_TEXT_B64 = 200;                  // 短于这个长度不像真图片, 不拦
  const B64_ONLY_RE  = /^[A-Za-z0-9+/=]+$/;

  /**
   * 判断一段粘贴文本"整体上就是一张图"。
   * 必须先整体判断: 用户平时粘贴的正文里偶尔也会出现过 base64,
   * 只有整段文本(去掉所有空白)都符合 base64 才敢拦。
   * @returns {{mime:string, base64:string, bytes:number}|null}
   */
  function parseImageText(raw) {
    if (!raw || typeof raw !== 'string') return null;
    // 剪贴板里的 base64 可能被折行, 也可能带零宽字符
    const s = raw.replace(/[\s\u200b\ufeff]+/g, '');
    if (s.length < MIN_TEXT_B64) return null;

    let mime = '';
    let body = s;
    const m = TEXT_MIME_RE.exec(s);
    if (m) {
      mime = m[1].toLowerCase();
      body = s.slice(m[0].length);
    } else {
      // 裸 base64: 必须从魔数起步
      for (let i = 0; i < BARE_MAGIC.length; i++) {
        if (s.indexOf(BARE_MAGIC[i].head) === 0) { mime = BARE_MAGIC[i].mime; break; }
      }
      if (!mime) {
        // 不是"整段都是图" —— 但可能是"粘完图又在同一行接着打字"。
        // 用行级扫描器找一找: 只要整段文本【只由】这些图片片段组成
        // (允许首尾有空白), 就当作纯图片处理, 避免漏拦。
        const runs = findImageRuns(raw);
        if (!runs.length) return null;
        let strip = raw;
        for (let i = runs.length - 1; i >= 0; i--) {
          const r = runs[i];
          strip = strip.slice(0, r.start) + strip.slice(r.end);
        }
        if (strip.replace(/[\s\u200b\ufeff]+/g, '').length > 0) return null;  // 还夹着别的文字
        const only = runs.length === 1 ? runs[0].raw.replace(/[^A-Za-z0-9+/=]/g, '') : '';
        return only.length >= MIN_TEXT_B64 ? finishParse(only) : null;
      }
    }
    if (!B64_ONLY_RE.test(body)) return null;   // 混了别的字符 -> 不是图片文本
    return finishParse(body);
  }

  function finishParse(body) {
    let mime = '';
    for (let i = 0; i < BARE_MAGIC.length; i++) {
      if (body.indexOf(BARE_MAGIC[i].head) === 0) { mime = BARE_MAGIC[i].mime; break; }
    }
    if (!mime) mime = 'image/png';   // 带 data: 前缀但魔数未知, 交给浏览器判断
    return { mime, base64: body, bytes: Math.round(body.length * 0.75) };
  }

  /** 只要"像不像"的轻量版, 给粘贴入口做第一道判断用 */
  function looksLikeImageText(raw) {
    return parseImageText(raw) !== null;
  }

  // ---- 文档级扫描: 在一段正文里找出所有"图片文本"片段 ----
  const B64_MAGICS = ['iVBORw0KGgo', '/9j/', 'R0lGOD', 'UklGR'];
  const B64_MAGIC_HEAD_RE = /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR)/;
  // 一"行"允许只由 base64 字符和空格/制表符组成 (截图粘贴常被空格折行),
  // ⚠ 绝不含 \n —— 否则会越过换行把下一段正文一起吞掉。
  const B64_LINE_RE = /^[A-Za-z0-9+/= \t]+$/;
  const RUN_MIN     = 200;

  /**
   * 扫描整段文本, 返回所有裸 base64 图片片段 (含多行折行的)。
   * 返回 [{ raw, start, end }], raw 是原文(可能跨行), start/end 是下标。
   *
   * 两遍扫描, 覆盖两种真实形态:
   *   pass1  跨行折行: 连续若干行"每行都只由 base64 字符+空格组成",
   *          且拼起来以图片魔数开头 —— 覆盖"截图工具把长串按行折断"。
   *   pass2  行内混排: 某行中间出现魔数, 从魔数向后贪心吃 base64 字符,
   *          停在任何非 base64 字符处 —— 覆盖"粘完图片又在同一行接着打字"。
   *
   * 安全边界: 必须在魔数处起步 + 连续长度 >= 200, 普通正文不可能满足
   * (中文/标点都不是 base64 字符, 长度也上不去), 不会误伤。
   */
  function findImageRuns(text) {
    const out = [];
    if (!text || typeof text !== 'string' || text.length < RUN_MIN) return out;

    // 按行切, 记住每行起始下标
    const lines = [];
    let p = 0;
    while (p <= text.length) {
      const nl = text.indexOf('\n', p);
      const end = nl === -1 ? text.length : nl;
      lines.push({ start: p, end, raw: text.slice(p, end) });
      if (nl === -1) break;
      p = nl + 1;
    }

    const norm  = (s) => s.replace(/\r$/, '').trim();
    const isB64 = (s) => { const v = norm(s); return v.length > 0 && B64_LINE_RE.test(v); };
    const covered = new Set();

    // ---- pass1: 跨行折行 ----
    let i = 0;
    while (i < lines.length) {
      if (!isB64(lines[i].raw)) { i++; continue; }
      let j = i, total = 0;
      const buf = [];
      while (j < lines.length && isB64(lines[j].raw)) {
        const v = norm(lines[j].raw);
        buf.push(v);
        total += v.replace(/[ \t]/g, '').length;
        j++;
      }
      const joined = buf.join('').replace(/[ \t]/g, '');
      if (total >= RUN_MIN && B64_MAGIC_HEAD_RE.test(joined)) {
        out.push({
          start: lines[i].start,
          end:   lines[j - 1].end,
          raw:   text.slice(lines[i].start, lines[j - 1].end)
        });
        for (let k = i; k < j; k++) covered.add(k);
        i = j;
      } else {
        i++;
      }
    }

    // ---- pass2: 行内 (含"图片后面接着打字"的情况) ----
    for (let k = 0; k < lines.length; k++) {
      if (covered.has(k)) continue;
      const line = lines[k].raw.replace(/\r$/, '');
      if (line.length < RUN_MIN) continue;

      // 找魔数出现位置, 且它前面不能是 base64 字符(避免从长串中间截断)
      let mi = -1;
      for (let q = 0; q < B64_MAGICS.length; q++) {
        const mag = B64_MAGICS[q];
        let at = line.indexOf(mag);
        while (at !== -1) {
          const prev = at > 0 ? line.charAt(at - 1) : '';
          if (!prev || !/[A-Za-z0-9+/]/.test(prev)) { mi = at; break; }
          at = line.indexOf(mag, at + 1);
        }
        if (mi !== -1) break;
      }
      if (mi === -1) continue;

      // 从魔数向后贪心吃 base64 字符(允许夹杂空格/制表符)
      let q = mi;
      while (q < line.length && /[A-Za-z0-9+/= \t]/.test(line.charAt(q))) q++;
      const seg = line.slice(mi, q).replace(/[ \t]+$/, '');
      if (seg.length < RUN_MIN) continue;

      out.push({ start: lines[k].start + mi, end: lines[k].start + mi + seg.length, raw: seg });
    }

    out.sort((a, b) => a.start - b.start);
    // 去重叠 (保留更长的那个)
    const merged = [];
    for (let k = 0; k < out.length; k++) {
      const cur = out[k];
      const last = merged[merged.length - 1];
      if (last && cur.start < last.end) {
        if (cur.end > last.end) { last.end = cur.end; last.raw = text.slice(last.start, last.end); }
        continue;
      }
      merged.push(cur);
    }
    return merged;
  }

  function base64ToBlob(b64, mime) {
    const bin = atob(b64);
    const len = bin.length;
    const u8  = new Uint8Array(len);
    for (let i = 0; i < len; i++) u8[i] = bin.charCodeAt(i);
    return new Blob([u8], { type: mime });
  }

  function makeFile(blob, mime, ext) {
    const name = 'pasted-' + Date.now() + '.' + (ext || 'png');
    try {
      return new File([blob], name, { type: mime });
    } catch (_) {
      // 极老环境没有 File 构造器, 退化成带 name 的 Blob
      blob.name = name;
      return blob;
    }
  }

  /**
   * 把粘贴进来的文本还原成图片文件。
   * 返回值约定:
   *   null            -> 不是图片文本, 调用方应放行浏览器默认粘贴
   *   { file }        -> 拿到了文件, 走正常 prepare 压缩流程
   *   { error: '...' }-> 确实是图片但处理不了; 调用方必须 preventDefault,
   *                      绝不能让原文落进 textarea
   */
  function fromPastedText(raw) {
    const p = parseImageText(raw);
    if (!p) return null;
    if (p.bytes > HARD_BYTES) {
      return {
        error: '粘贴的图片约 ' + humanSize(p.bytes) + ', 超过 ' +
               Math.round(HARD_BYTES / 1024 / 1024) + 'MB 上限, 请先裁剪再插入'
      };
    }
    try {
      const blob = base64ToBlob(p.base64, p.mime);
      const hit  = BARE_MAGIC.filter(g => g.mime === p.mime)[0];
      return { file: makeFile(blob, p.mime, hit ? hit.ext : 'png') };
    } catch (err) {
      console.error('[ImageUtil] base64 decode failed:', err);
      return { error: '粘贴的图片数据已损坏, 无法解码, 请重新截图后粘贴' };
    }
  }

  return {
    prepare, readAsDataURL, humanSize, dataUrlBytes,
    parseImageText, looksLikeImageText, fromPastedText, findImageRuns
  };
})();

function formatDateTime(iso) {
  if (!iso) return '';
  return iso;  // 主进程已经格式化为本地时区字符串
}
