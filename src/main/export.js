// ============================================================
// 导出模块
// - .md  : 直接写文本, 图片用 data:image/...;base64,... 内嵌
//
// [第三轮修复 2026-10-26] FIX3-IMG-2026-10-26
// 导出前统一用 stripBareBase64 清掉"裸 base64"(飞书截图剪贴板粘进来的
// 那串 iVBORw0KGgo..., 没有 data:image 前缀)。不清的话它会原样写进
// .md / .txt / .docx, 把导出文件污染成几 MB 乱码。
// - .txt : 写纯文本, 图片转成 [图片: xxx.png] 标记
// - .docx: 用 docx 库生成, 图片通过 media.addImage 真实内嵌
// ============================================================

const fs = require('fs');
const path = require('path');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
        ImageRun, Table, TableRow, TableCell, WidthType, BorderStyle } = require('docx');

// 解析 data: URI 图片, 返回 { buffer, ext }
function parseDataUri(dataUri) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUri || '');
  if (!m) return null;
  const mime = m[1].toLowerCase();
  const b64  = m[2];
  const extMap = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg':  'jpg',
    'image/gif':  'gif',
    'image/webp': 'webp',
    'image/bmp':  'bmp',
    'image/svg+xml': 'svg'
  };
  const ext = extMap[mime] || 'png';
  return { buffer: Buffer.from(b64, 'base64'), mime, ext };
}

// 从 markdown 中抽取所有图片的 data URI (按出现顺序, 不去重)
//
// [修复 2026-10-26] 原来这里用 Set 去重, 但 markImages() 是把"每一处"
// 图片都换成占位符 (不去重)。同一张图在日记里出现两次时, 占位符有 2 个、
// 数据只有 1 份, 第二个占位符解析不到 dataUri 就被静默跳过 —— 导出
// docx 时图直接消失, 且没有任何提示。改为不去重, 与占位符数量严格 1:1。
function extractImageDataUris(md) {
  const out = [];
  const re = /!\[[^\]]*\]\((data:image\/[^)]+)\)/g;
  let m;
  while ((m = re.exec(md)) !== null) {
    out.push(m[1]);
  }
  return out;
}

// ------------------------------------------------------------
// [第三轮修复 2026-10-26] FIX3-IMG-2026-10-26
// 导出前清理"裸 base64"。
//
// 飞书等截图工具经剪贴板粘贴进来的是一串没有 data:image 前缀的
// 纯 base64 (PNG 以 iVBORw0KGgo 开头)。它既不是合法 markdown 图片,
// 也不该原样出现在导出文件里 —— 否则导出的 .md/.txt 会带上几 MB 乱码。
//
// 逐行判定, 不用含 \s 的正则: 英文正文本身就是合法 base64 字符,
// 含 \s 的正则能跨行把下一段正文一起吃掉。
// ------------------------------------------------------------
const B64_MAGICS = ['iVBORw0KGgo', '/9j/', 'R0lGOD', 'UklGR'];
const B64_LINE_RE = /^[A-Za-z0-9+/= \t]+$/;

function stripBareBase64(md) {
  if (!md || md.length < 200) return md || '';
  const lines = String(md).split('\n');
  const out = [];
  let i = 0;
  const isHead = (s) => B64_MAGICS.some(m => s.indexOf(m) === 0);

  while (i < lines.length) {
    const cur = lines[i].replace(/\r$/, '').trim();
    if (!cur || !B64_LINE_RE.test(cur)) { out.push(lines[i]); i++; continue; }

    // 连续的纯 base64 行
    let j = i, total = 0;
    const buf = [];
    while (j < lines.length) {
      const s = lines[j].replace(/\r$/, '').trim();
      if (!s || !B64_LINE_RE.test(s)) break;
      buf.push(s);
      total += s.replace(/[ \t]/g, '').length;
      j++;
    }
    const joined = buf.join('').replace(/[ \t]/g, '');
    if (total >= 200 && isHead(joined)) {
      out.push('［图片数据，已省略］');
      i = j;
    } else {
      // 这一行可能是"图片后面接着打字": 从魔数处截掉尾巴上的长串
      let hit = -1;
      for (let q = 0; q < B64_MAGICS.length && hit === -1; q++) {
        const at = cur.indexOf(B64_MAGICS[q]);
        if (at >= 0) hit = at;
      }
      if (hit >= 0 && cur.length - hit >= 200) {
        out.push(cur.slice(0, hit) + '［图片数据，已省略］');
      } else {
        out.push(lines[i]);
      }
      i++;
    }
  }
  return out.join('\n');
}

// 把 markdown 中的 data URI 图片替换为占位符 (后续根据节点插入真实图片)
const IMG_PLACEHOLDER = '\u0000IMG_PLACEHOLDER_\u0000';
function markImages(md) {
  const re = /!\[[^\]]*\]\((data:image\/[^)]+)\)/g;
  return md.replace(re, IMG_PLACEHOLDER);
}

// 极简 markdown 解析: 把文本切成行节点
// 支持: 标题(#, ##, ###), 段落, 无序列表(- ), 有序列表(1. ), 代码块(```), 图片占位符
function mdToBlocks(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  function parseInline(text) {
    // 暂时只解析 inline 图片占位符 (其他 inline 语法保留为纯文本)
    const out = [];
    const re = new RegExp(`${IMG_PLACEHOLDER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|([^${'\0'}]+)`, 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[0] === IMG_PLACEHOLDER) {
        out.push({ type: 'image' });
      } else if (m[1]) {
        out.push({ type: 'text', text: m[1] });
      }
    }
    return out;
  }

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (!line.trim()) { i++; continue; }

    // 代码块
    if (/^```/.test(line)) {
      const lang = line.replace(/^```/, '').trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        buf.push(lines[i]); i++;
      }
      i++; // 跳过结尾 ```
      blocks.push({ type: 'code', lang, text: buf.join('\n') });
      continue;
    }

    // 标题
    let h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      const level = h[0].indexOf(' ');
      blocks.push({ type: 'heading', level, text: h[1] });
      i++; continue;
    }

    // 无序列表 (合并连续 - 行)
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^[-*]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    // 段落 (合并相邻非空行)
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() &&
           !/^#{1,6}\s+/.test(lines[i]) &&
           !/^[-*]\s+/.test(lines[i]) &&
           !/^\d+\.\s+/.test(lines[i]) &&
           !/^```/.test(lines[i])) {
      para.push(lines[i]); i++;
    }
    blocks.push({ type: 'paragraph', text: para.join('\n') });
  }

  // 给 paragraph/heading/ul/ol/code 里的文本做 inline 切分
  blocks.forEach(b => {
    if (b.type === 'paragraph' || b.type === 'heading' || b.type === 'code') {
      b.inlines = parseInline(b.text);
    } else if (b.type === 'ul' || b.type === 'ol') {
      b.inlines = b.items.map(parseInline);
    }
  });

  return blocks;
}

// 把 inline 节点变成 docx 文本/图片 children
function inlineToChildren(inlines, imgResolver) {
  const children = [];
  for (const it of inlines) {
    if (it.type === 'image') {
      const dataUri = imgResolver.next();
      if (dataUri) {
        const parsed = parseDataUri(dataUri);
        if (parsed) {
          children.push(new ImageRun({
            data: parsed.buffer,
            transformation: { width: 480, height: 320 },
            type: parsed.ext === 'jpg' ? 'jpg'
                : parsed.ext === 'gif' ? 'gif'
                : parsed.ext === 'png' ? 'png'
                : 'png'
          }));
        }
      }
    } else {
      children.push(new TextRun({ text: it.text, size: 22 }));
    }
  }
  return children;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

// 把 markdown 渲染成简单的 HTML 片段 (用于 .docx 文本块回退策略的备用)
// 当前导出直接走 docx 节点, 但保留这个函数以便未来扩展
function mdToHtml(md) {
  let html = md;
  // 图片
  html = html.replace(/!\[([^\]]*)\]\((data:image\/[^)]+)\)/g,
    (_, alt, src) => `<img alt="${escapeHtml(alt)}" src="${src}" />`);
  // 代码块
  html = html.replace(/```([a-zA-Z0-9]*)\n([\s\S]*?)```/g,
    (_, lang, code) => `<pre><code class="lang-${lang}">${escapeHtml(code)}</code></pre>`);
  // 标题
  html = html.replace(/^######\s+(.+)$/gm, '<h6>$1</h6>')
             .replace(/^#####\s+(.+)$/gm, '<h5>$1</h5>')
             .replace(/^####\s+(.+)$/gm,  '<h4>$1</h4>')
             .replace(/^###\s+(.+)$/gm,   '<h3>$1</h3>')
             .replace(/^##\s+(.+)$/gm,    '<h2>$1</h2>')
             .replace(/^#\s+(.+)$/gm,     '<h1>$1</h1>');
  // 粗体/斜体/行内代码
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')
             .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
             .replace(/\*([^*]+)\*/g, '<em>$1</em>');
  // 简单段落
  return html;
}

// ===== 各种格式的实现 =====
async function exportToMd({ outPath, rows }) {
  const parts = [];
  for (const r of rows) {
    parts.push(`# ${r.date} ${r.title ? '— ' + r.title : ''}`);
    parts.push('');
    parts.push(stripBareBase64(r.content || '') || '_(无内容)_');
    parts.push('');
    parts.push('---');
    parts.push('');
  }
  await fs.promises.writeFile(outPath, parts.join('\n'), 'utf-8');
}

async function exportToTxt({ outPath, rows }) {
  const parts = [];
  for (const r of rows) {
    parts.push(`====== ${r.date} ${r.title ? '— ' + r.title : ''} ======`);
    parts.push('');
    // 把图片标记替换成纯文本描述
    const cleaned = stripBareBase64(r.content || '').replace(/!\[[^\]]*\]\((data:image\/[^)]+)\)/g,
      (_, __) => '[图片]');
    parts.push(cleaned);
    parts.push('');
  }
  await fs.promises.writeFile(outPath, parts.join('\n'), 'utf-8');
}

async function exportToDocx({ outPath, rows }) {
  const sections = [];

  for (const r of rows) {
    // [第三轮修复] 先把裸 base64 清掉, 否则它会以纯文本形式整段进 docx
    const cleanContent = stripBareBase64(r.content || '');

    // 收集这一天所有图片 (按出现顺序)
    const imgs = extractImageDataUris(cleanContent);
    let idx = 0;
    const imgResolver = {
      next() { return imgs[idx++] || null; }
    };

    // 把 content 里图片替换成占位符, 再解析
    const marked = markImages(cleanContent);
    const blocks = mdToBlocks(marked);

    const children = [];

    // 日期作为主标题
    children.push(new Paragraph({
      heading: HeadingLevel.HEADING_1,
      children: [new TextRun({ text: `${r.date}  ${r.title || ''}`, bold: true })]
    }));

    for (const b of blocks) {
      switch (b.type) {
        case 'heading': {
          const lvl = Math.min(Math.max(b.level, 1), 6);
          const headingMap = {
            1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2,
            3: HeadingLevel.HEADING_3, 4: HeadingLevel.HEADING_4,
            5: HeadingLevel.HEADING_5, 6: HeadingLevel.HEADING_6
          };
          // [修复 2026-10-26] 原来直接 new TextRun({ text: b.text }) 用原始文本,
          // 标题里的图片会被写成一段 \u0000IMG_PLACEHOLDER_\u0000 乱码。
          // 改为走 inline 解析 (b.inlines 在 mdToBlocks 末尾已为 heading 备好),
          // 标题中的图片也能正常内嵌。
          const headRuns = inlineToChildren(b.inlines || [], imgResolver);
          if (!headRuns.length) headRuns.push(new TextRun({ text: b.text, bold: true }));
          children.push(new Paragraph({ heading: headingMap[lvl], children: headRuns }));
          break;
        }
        case 'paragraph': {
          const runs = inlineToChildren(b.inlines, imgResolver);
          if (runs.length === 0) runs.push(new TextRun({ text: '' }));
          children.push(new Paragraph({ children: runs }));
          break;
        }
        case 'ul':
        case 'ol': {
          b.inlines.forEach((itemInlines, n) => {
            const runs = inlineToChildren(itemInlines, imgResolver);
            children.push(new Paragraph({
              bullet: b.type === 'ul' ? { level: 0 } : undefined,
              numbering: b.type === 'ol' ? { reference: 'default-numbering', level: 0 } : undefined,
              children: runs.length ? runs : [new TextRun({ text: '' })]
            }));
          });
          break;
        }
        case 'code': {
          const codeText = b.text;
          const lines = codeText.split('\n');
          for (const line of lines) {
            children.push(new Paragraph({
              children: [new TextRun({
                text: line || ' ',
                font: 'Consolas',
                size: 20
              })]
            }));
          }
          break;
        }
      }
    }

    // 每天之间加分隔线
    children.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
    children.push(new Paragraph({
      border: { bottom: { color: 'cccccc', size: 6, style: BorderStyle.SINGLE } },
      children: [new TextRun({ text: '' })]
    }));

    sections.push({
      properties: {},
      children
    });
  }

  const doc = new Document({
    creator: 'WorkJournal',
    title: '工作日记导出',
    numbering: {
      config: [{
        reference: 'default-numbering',
        levels: [{
          level: 0,
          format: 'decimal',
          text: '%1.',
          alignment: AlignmentType.START
        }]
      }]
    },
    sections
  });

  const buf = await Packer.toBuffer(doc);
  await fs.promises.writeFile(outPath, buf);
}

async function exportToFile({ format, outPath, rows }) {
  if (format === 'md')   return exportToMd({ outPath, rows });
  if (format === 'txt')  return exportToTxt({ outPath, rows });
  if (format === 'docx') return exportToDocx({ outPath, rows });
  throw new Error(`不支持的导出格式: ${format}`);
}

module.exports = { exportToFile };
