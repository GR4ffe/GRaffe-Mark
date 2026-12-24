// ============================================================
// 轻量 Markdown 渲染器 (自实现, 不依赖第三方库)
// 支持: 标题、粗体/斜体/删除线、行内代码、代码块、列表、引用、
//       分割线、链接、图片 (含 data: URI 与 <img> 标签)
//
// ------------------------------------------------------------
// [第二轮修复 2026-10-26] 图片"渲染成一堆字符 + 页面卡死"
// FIX2-IMG-2026-10-26  (安装脚本用它做 ASCII 版本校验, 勿删)
//
// 现象: 粘贴/导入图片后, 预览区出现密密麻麻的英数字符, 界面随即假死。
//
// 根因(两层, 叠加放大):
//   A. 解析时机错了。旧版在 renderInline 里匹配图片, 而 renderInline
//      收到的文本已经是"段落多行 join(' ') 之后"的结果 —— 一条被折行
//      的 data URI 中间被塞进空格, 正则匹配失败, 于是整段几 MB 的
//      base64 原样当纯文本灌进 <p>。Chromium 要给这几百万个字符做
//      折行排版, 主线程直接卡死。
//   B. 正则写了重叠量词。旧写法
//        (data:image\/...;base64,[A-Za-z0-9+\=\s]*)\s*\)
//      字符类本身已经包含 \s, 后面又跟 \s*\) —— 未闭合时每个起点都要
//      指数级尝试组合, 实测 2KB 输入就要 60ms, 4KB 要 242ms,
//      MB 级必然锁死页面。
//
// 方案:
//   1. render() 一开始就做【文档级图片预抽取】, 在 split('\n') 之前
//      完成, 把图片语法换成不含任何 markdown 元字符的私用占位符。
//   2. 抽取正则的字符类之后紧跟字面量 ")", 不再有重叠量词; 未闭合时
//      每个起点最多线性扫一遍, 总复杂度线性。
//   3. 兜底: 任何逃过抽取的、>=200 字符的 base64 一律折叠成一条提示,
//      绝不允许它进入 DOM —— 这是"页面卡死"的最后一道闸。
//   4. 单张图 / 整篇文档都有体积预算, 超了折叠并给出原因, 不静默吞掉。
//   5. 渲染结果做一层 key 缓存, 相同文本重复渲染时直接返回。
// ------------------------------------------------------------

const Markdown = (() => {
  // ---------------- 常量 ----------------
  const MAX_ALT     = 300;                 // alt 文本截断长度
  const MAX_IMG_LEN = 20 * 1024 * 1024;    // 单张图 src 字符数上限
  const MAX_DOC_IMG = 40 * 1024 * 1024;    // 整篇文档图片总量预算

  // 图片占位符: \u0000bimg<序号>\u0000
  // 不含 []()*_~` 等 markdown 元字符, 不会被后续行内规则误伤。
  const TOKEN_G = /\u0000bimg(\d+)\u0000/gi;

  function token(i) { return '\u0000bimg' + i + '\u0000'; }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // base64 字符数 -> 原始字节的 MB 数 (base64 长度 * 0.75)
  function mbOf(len) {
    const n = Math.round(len * 0.75 / 1048576 * 10) / 10;
    return n < 0.1 ? '<0.1' : String(n);
  }

  function warnBadge(label) {
    return '<span class="md-img-warn">' + escapeHtml(label) + '</span>';
  }

  // ============================================================
  // 文档级图片预抽取
  // 输入原始 markdown, 输出把图片语法替换成占位符后的文本;
  // store 里按序号存 { type:'image'|'warn', ... }。
  // ============================================================
  function extractImages(md, store) {
    let budget = MAX_DOC_IMG;

    const put = (alt, rawSrc) => {
      const src = String(rawSrc || '').replace(/\s+/g, '');
      if (!src) return '';
      const name = String(alt || '').slice(0, MAX_ALT);

      if (src.length > MAX_IMG_LEN) {
        store.push({ type: 'warn', label: '［图片过大（' + mbOf(src.length) + 'MB），已折叠。建议压缩后再插入］' });
      } else if (src.length > budget) {
        store.push({ type: 'warn', label: '［图片超出本文档显示预算，已折叠］' });
      } else {
        budget -= src.length;
        store.push({ type: 'image', alt: name, src });
      }
      return token(store.length - 1);
    };

    // 1) <img src="data:image/...;base64,...">  (从网页/文档粘贴时常见)
    //    [^>]{0,3000}? 惰性且字符类不含 '>', 不存在嵌套回溯。
    md = md.replace(
      /<img\b[^>]{0,3000}?\bsrc\s*=\s*["'](data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*)["'][^>]{0,3000}>/gi,
      (_, src) => put('', src)
    );

    // 2) ![alt](data:image/...;base64,...)
    //    字符类含 \s 以兼容被折行/带空格的 base64; 后面【直接跟 ")"】,
    //    与旧版 "\s*)" 不同, 不存在重叠量词 -> 线性。
    md = md.replace(
      /!\[([^\]\n]{0,300})\]\(\s*(data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]*)\)/gi,
      (_, alt, src) => put(alt, src)
    );

    // 3) ![alt](普通 URL)  —— URL 里不可能出现空白, 直接排除
    md = md.replace(
      /!\[([^\]\n]{0,300})\]\(\s*([^)\s]{1,2048})\s*\)/g,
      (_, alt, src) => put(alt, src)
    );

    // 4) 最后一道闸: 任何逃过上面三条的、超长 base64 一律折叠成提示。
    //    宁可少显示一张图, 也绝不让它变成几百万个字符的纯文本。
    //    注意这里也走占位符, 不能直接拼 HTML —— 否则这段内容若落在
    //    代码块里, 会被当成代码原文转义显示出一堆标签。
    md = md.replace(
      /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{200,}/gi,
      (m) => {
        store.push({ type: 'warn', label: '［图片数据未能解析（' + mbOf(m.length) + 'MB），已折叠。请删除后重新插入］' });
        return token(store.length - 1);
      }
    );

    // 5) [第三轮修复] 没有 data:image 前缀的"裸 base64"
    //    FIX3-IMG-2026-10-26
    //
    //    飞书 / QQ / 微信的截图剪贴板常常只给 text/plain, 里面是 PNG
    //    的裸 base64, 形如 iVBORw0KGgoAAAANSUhEUg... —— 第 4 条兜底
    //    正则强制要求 "data:image/...;base64," 前缀, 对它是【完全失明】,
    //    于是整串原样进了 DOM, 就是你看到的那一堆字符。
    //
    //    这里按文件魔数认人, 不靠前缀:
    //      PNG  iVBORw0KGgo   JPEG /9j/   GIF R0lGOD   WEBP UklGR
    //
    //    ⚠ 关键细节: 字符类里【不能放 \s】。\s 含 \n, 贪婪匹配会越过
    //    换行一直吃到下一段正文里去 —— 因为英文字母本身也是合法的
    //    base64 字符, "AAAA...\n\nafter" 会把 after 一起吞掉。
    //    所以统一交给 ImageUtil.findImageRuns: 它逐行判定, 只吞
    //    "整行都由 base64 字符组成"的连续行, 不会跨进正文。
    const runs = (typeof ImageUtil !== 'undefined' && ImageUtil.findImageRuns)
      ? ImageUtil.findImageRuns(md)
      : scanBareBase64(md);

    for (let i = runs.length - 1; i >= 0; i--) {
      const r = runs[i];
      store.push({
        type: 'warn',
        label: '［图片数据未能解析（' + mbOf(r.raw.length) + 'MB），已折叠。请删除后重新粘贴］'
      });
      md = md.slice(0, r.start) + token(store.length - 1) + md.slice(r.end);
    }

    return md;
  }

  // ------------------------------------------------------------
  // 兜底扫描器 (ImageUtil 未加载时使用)
  // 与 ImageUtil.findImageRuns 的两遍扫描逻辑保持一致:
  //   pass1 跨行折行  pass2 行内混排(图片后面接着打字)
  // 绝不用含 \s 的正则 —— 英文正文本身就是合法 base64 字符,
  // \s 能跨行把后面的 "after" 一起吃掉。
  // ------------------------------------------------------------
  const B64_MAGICS_M = ['iVBORw0KGgo', '/9j/', 'R0lGOD', 'UklGR'];
  const B64_HEAD_RE  = /^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR)/;
  const B64_LINE_RE  = /^[A-Za-z0-9+/= \t]+$/;

  function scanBareBase64(text) {
    const out = [];
    if (!text || text.length < 200) return out;
    const lines = text.split('\n');
    const patch = [];
    let off = 0;
    for (let k = 0; k < lines.length; k++) { patch.push(off); off += lines[k].length + 1; }

    const norm  = (s) => s.replace(/\r$/, '').trim();
    const isB64 = (s) => { const v = norm(s); return v.length > 0 && B64_LINE_RE.test(v); };
    const covered = new Set();

    // pass1: 跨行折行
    let i = 0;
    while (i < lines.length) {
      if (!isB64(lines[i])) { i++; continue; }
      let j = i, total = 0;
      const buf = [];
      while (j < lines.length && isB64(lines[j])) {
        const v = norm(lines[j]);
        buf.push(v);
        total += v.replace(/[ \t]/g, '').length;
        j++;
      }
      const joined = buf.join('').replace(/[ \t]/g, '');
      if (total >= 200 && B64_HEAD_RE.test(joined)) {
        const start = patch[i];
        const end   = patch[j - 1] + lines[j - 1].length;
        out.push({ raw: text.slice(start, end), start, end });
        for (let k = i; k < j; k++) covered.add(k);
        i = j;
      } else { i++; }
    }

    // pass2: 行内混排
    for (let k = 0; k < lines.length; k++) {
      if (covered.has(k)) continue;
      const line = lines[k].replace(/\r$/, '');
      if (line.length < 200) continue;
      let mi = -1;
      for (let q = 0; q < B64_MAGICS_M.length; q++) {
        const mag = B64_MAGICS_M[q];
        let at = line.indexOf(mag);
        while (at !== -1) {
          const prev = at > 0 ? line.charAt(at - 1) : '';
          if (!prev || !/[A-Za-z0-9+/]/.test(prev)) { mi = at; break; }
          at = line.indexOf(mag, at + 1);
        }
        if (mi !== -1) break;
      }
      if (mi === -1) continue;
      let q = mi;
      while (q < line.length && /[A-Za-z0-9+/= \t]/.test(line.charAt(q))) q++;
      const seg = line.slice(mi, q).replace(/[ \t]+$/, '');
      if (seg.length < 200) continue;
      out.push({ raw: seg, start: patch[k] + mi, end: patch[k] + mi + seg.length });
    }

    out.sort((a, b) => a.start - b.start);
    return out;
  }

  // ============================================================
  // 行内语法
  // ============================================================
  function renderInline(text, store) {
    if (text == null || text === '') return '';
    const stores = [];                       // 行内代码暂存区
    const PH = (i) => '\u0000PH' + i + '\u0000';

    // 1. 行内代码先保护, 避免里面的 * _ ~ 被后续规则破坏
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
      stores.push(code);
      return PH(stores.length - 1);
    });

    // 2. 链接 [text](href)
    //    href 用 [^)\s]+ 限定, 不含空白, 线性扫描
    text = text.replace(/\[([^\]\n]{1,300})\]\(\s*([^)\s]{1,2048})\s*\)/g,
      (_, label, href) => {
        const safeHref = /^(https?:|mailto:|data:)/i.test(href) ? href : '#';
        return '<a href="' + safeAttr(safeHref) + '" target="_blank" rel="noopener">'
             + escapeHtml(label) + '</a>';
      });

    // 3. 删除线
    text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');

    // 4. 粗体
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_\n]+)__/g,     '<strong>$1</strong>');

    // 5. 斜体
    text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    text = text.replace(/(^|[^_])_([^_\n]+)_/g,   '$1<em>$2</em>');

    // 6. 还原行内代码
    text = text.replace(/\u0000PH(\d+)\u0000/g, (_, idx) => {
      const code = stores[+idx];
      return code == null ? '' : '<code>' + escapeHtml(code) + '</code>';
    });

    // 7. 还原图片占位符
    text = text.replace(TOKEN_G, (_, idx) => {
      const s = store[+idx];
      if (!s) return '';
      if (s.type === 'warn') return warnBadge(s.label);
      return '<img alt="' + escapeHtml(s.alt) + '" src="' + safeAttr(s.src) + '" />';
    });

    return text;
  }

  // [性能] 内嵌图片的 src 是一整段 base64 (可能几百 KB)。旧代码对它整体
  // 跑 escapeHtml, 每次重渲染逐字符过一遍正则。base64 的字符集本身不含
  // & < > " ', 校验通过就直接拼; 只有异常内容才退回转义。
  const SAFE_SRC_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;
  function safeAttr(src) {
    const s = String(src || '');
    if (!s) return '';
    if (SAFE_SRC_RE.test(s)) return s;      // 快速通道, 跳过逐字符转义
    if (s.length > 4096) return '';         // 超长且格式可疑: 丢弃, 别卡主线程
    return escapeHtml(s);
  }

  // ============================================================
  // 块级渲染
  // ============================================================
  let cacheKey = '';
  let cacheHtml = '';

  function render(md) {
    if (md == null || md === '') return '';
    const raw = String(md);
    if (raw === cacheKey) return cacheHtml;

    const store = [];
    const srcText = extractImages(raw, store);
    const lines = srcText.replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let i = 0;

    const isBlockStart = (t) =>
      /^#{1,6}\s+/.test(t) || /^[-*]\s+/.test(t) || /^\d+\.\s+/.test(t) ||
      /^>\s+/.test(t)    || /^```/.test(t)  || /^\s*([-*_])\1{2,}\s*$/.test(t);

    while (i < lines.length) {
      const line = lines[i];

      // 空行
      if (!line.trim()) { i++; continue; }

      // 代码块 ```lang ... ```
      const fence = /^```([a-zA-Z0-9]*)\s*$/.exec(line);
      if (fence) {
        const buf = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          buf.push(lines[i]); i++;
        }
        i++;
        // 代码块里的图片占位符还原成简短文字, 避免 \u0000 控制符漏出来
        const code = buf.join('\n').replace(TOKEN_G, (_, idx) => {
          const s = store[+idx];
          return s && s.type === 'image' ? '![图片]' : '';
        });
        out.push('<pre><code>' + escapeHtml(code) + '</code></pre>');
        continue;
      }

      // 标题
      const heading = /^(#{1,6})\s+(.+)$/.exec(line);
      if (heading) {
        const lvl = heading[1].length;
        out.push('<h' + lvl + '>' + renderInline(heading[2], store) + '</h' + lvl + '>');
        i++; continue;
      }

      // 分割线
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { out.push('<hr/>'); i++; continue; }

      // 引用
      if (/^>\s+/.test(line)) {
        const buf = [];
        while (i < lines.length && /^>\s+/.test(lines[i])) {
          buf.push(lines[i].replace(/^>\s+/, '')); i++;
        }
        out.push('<blockquote>' + renderInline(buf.join(' '), store) + '</blockquote>');
        continue;
      }

      // 无序列表
      if (/^[-*]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^[-*]\s+/, '')); i++;
        }
        out.push('<ul>' + items.map(t => '<li>' + renderInline(t, store) + '</li>').join('') + '</ul>');
        continue;
      }

      // 有序列表
      if (/^\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\d+\.\s+/, '')); i++;
        }
        out.push('<ol>' + items.map(t => '<li>' + renderInline(t, store) + '</li>').join('') + '</ol>');
        continue;
      }

      // 段落
      const buf = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
        buf.push(lines[i]); i++;
      }
      const joined = buf.join(' ');
      const inner = renderInline(joined, store);
      // 整段只有图片时用 div, 避免 <p> 内 img 产生的行高/对齐问题
      if (/^(?:\u0000bimg\d+\u0000\s*)+$/.test(joined)) {
        out.push('<div class="md-img-block">' + inner + '</div>');
      } else {
        out.push('<p>' + inner + '</p>');
      }
    }

    cacheKey = raw;
    cacheHtml = out.join('\n');
    return cacheHtml;
  }

  return { render };
})();