/* DocForge tools: every converter/editor runs 100% in the browser. */
const { PDFDocument, StandardFonts, rgb, degrees } = PDFLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';

/* ---------- helpers ---------- */
/* Android WebView hands out File objects that stop being readable once the <input> is cleared
   or the picker's temporary permission lapses (NotReadableError). So copy every picked file into
   memory immediately, in chunks, before doing anything else. */
const BIG_FILE = 256 << 20;  // above this we never copy into RAM (videos can be many GB)
async function snapshot(f) {
  if (!f || f._snap || f.size > BIG_FILE) return f;
  const CH = 8 << 20, parts = [];
  try {
    for (let o = 0; o < f.size; o += CH) parts.push(await f.slice(o, Math.min(f.size, o + CH)).arrayBuffer());
  } catch (e1) {
    try {  // second route: FileReader
      parts.length = 0;
      for (let o = 0; o < f.size; o += CH) parts.push(await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(f.slice(o, Math.min(f.size, o + CH))); }));
    } catch (e2) {
      throw new Error('This device would not let DocForge read "' + f.name + '". Pick the file again from "Files" / "Downloads" (not from a cloud-only item that has not been downloaded), or copy it to local storage first. (' + (e2.name || e1.name) + ')');
    }
  }
  const out = new File(parts, f.name, { type: f.type, lastModified: f.lastModified }); out._snap = true; return out;
}
const snapshotAll = async list => { const r = []; for (const f of list) r.push(await snapshot(f)); return r; };
const buf = f => f.arrayBuffer();
const base = n => n.replace(/\.[^.]+$/, '');
const ext = n => (n.split('.').pop() || '').toLowerCase();
const blobOf = (bytes, type) => new Blob([bytes], { type });
const PDF = 'application/pdf';
const ok = (name, blob) => ({ name, blob });

function parseRanges(spec, total) {
  spec = (spec || '').trim();
  if (!spec) return [...Array(total).keys()];
  const out = [];
  for (const part of spec.split(',')) {
    const m = part.trim().match(/^(\d*)\s*(?:-\s*(\d*))?$/);
    if (!m || (!m[1] && !m[2])) throw new Error(`Bad page range: "${part}"`);
    const a = m[1] ? +m[1] : 1;
    const b = m[0].includes('-') ? (m[2] ? +m[2] : total) : a;
    if (a < 1 || b > total || a > b) throw new Error(`Page range "${part}" is outside 1-${total}`);
    for (let i = a; i <= b; i++) out.push(i - 1);
  }
  return out;
}
const loadPdf = async f => PDFDocument.load(await buf(f), { ignoreEncryption: true });
const zipOf = async items => {
  const z = new JSZip();
  items.forEach(i => z.file(i.name, i.blob));
  return z.generateAsync({ type: 'blob' });
};
async function pdfjsDoc(f) {
  return pdfjsLib.getDocument({ data: new Uint8Array(await buf(f)) }).promise;
}
function canvasBlob(c, type, q) {
  return new Promise(r => c.toBlob(r, type, q));
}
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { /* url revoked after draw by caller via GC; small files */ }
}
async function imageToBytes(file) {
  // returns {bytes, kind:'png'|'jpg', w, h}; converts webp/gif/bmp through canvas
  const e = ext(file.name);
  const img = await loadImage(file);
  if (e === 'jpg' || e === 'jpeg') return { bytes: new Uint8Array(await buf(file)), kind: 'jpg', w: img.naturalWidth, h: img.naturalHeight };
  if (e === 'png') return { bytes: new Uint8Array(await buf(file)), kind: 'png', w: img.naturalWidth, h: img.naturalHeight };
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  const b = await canvasBlob(c, 'image/png');
  return { bytes: new Uint8Array(await b.arrayBuffer()), kind: 'png', w: c.width, h: c.height };
}
async function embedImage(doc, file) {
  const im = await imageToBytes(file);
  const emb = im.kind === 'jpg' ? await doc.embedJpg(im.bytes) : await doc.embedPng(im.bytes);
  return emb;
}
function hexColor(h) {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}
function spot(pos, pw, ph, w, h, m = 36) {
  const x = pos.includes('left') ? m : pos.includes('right') ? pw - w - m : (pw - w) / 2;
  const y = pos.includes('top') ? ph - h - m : pos.includes('bottom') ? m : (ph - h) / 2;
  return { x, y };
}
const POS = ['top-left', 'top-center', 'top-right', 'center', 'bottom-left', 'bottom-center', 'bottom-right'];

/* ---------- text -> PDF layout engine (selectable text) ---------- */
async function textToPdf(blocks, { mono = false } = {}) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(mono ? StandardFonts.Courier : StandardFonts.Helvetica);
  const bold = await doc.embedFont(mono ? StandardFonts.CourierBold : StandardFonts.HelveticaBold);
  const W = 595, H = 842, M = 56, maxW = W - 2 * M;
  const cache = new Map();
  const clean = (s, font) => [...s.replace(/\t/g, '    ')].map(ch => {
    const k = font.name + ch;
    if (!cache.has(k)) { try { font.encodeText(ch); cache.set(k, ch); } catch { cache.set(k, '?'); } }
    return cache.get(k);
  }).join('');
  let page = doc.addPage([W, H]), y = H - M;
  for (const b of blocks) {
    const font = b.bold ? bold : reg, size = b.size || 11, lead = size * 1.35;
    const indent = b.indent || 0;
    const lines = [];
    for (const para of String(b.text).split('\n')) {
      let line = '';
      for (const word of clean(para, font).split(/(\s+)/)) {
        const t = line + word;
        if (font.widthOfTextAtSize(t, size) > maxW - indent && line.trim()) { lines.push(line.trimEnd()); line = word.trimStart(); }
        else line = t;
      }
      lines.push(line);
    }
    y -= b.before || 0;
    for (const l of lines) {
      if (y - lead < M) { page = doc.addPage([W, H]); y = H - M; }
      y -= lead;
      if (l) page.drawText(l, { x: M + indent, y, size, font, color: rgb(0.1, 0.1, 0.1) });
    }
    y -= b.after ?? 4;
  }
  return doc.save();
}
function htmlToBlocks(html) {
  const dom = new DOMParser().parseFromString(html, 'text/html');
  const blocks = [];
  const sizes = { H1: 22, H2: 18, H3: 15, H4: 13, H5: 12, H6: 11 };
  const walk = el => {
    for (const n of el.children) {
      const t = n.tagName;
      if (sizes[t]) blocks.push({ text: n.textContent.trim(), size: sizes[t], bold: true, before: 8, after: 6 });
      else if (t === 'P' || t === 'DIV' && !n.children.length || t === 'BLOCKQUOTE' || t === 'PRE') { const x = n.textContent.trim(); if (x) blocks.push({ text: x, indent: t === 'BLOCKQUOTE' ? 20 : 0 }); }
      else if (t === 'UL' || t === 'OL') [...n.children].forEach((li, i) => blocks.push({ text: (t === 'OL' ? `${i + 1}. ` : '• ') + li.textContent.trim(), indent: 14, after: 2 }));
      else if (t === 'TABLE') n.querySelectorAll('tr').forEach(tr => blocks.push({ text: [...tr.children].map(c => c.textContent.trim()).join('  |  '), after: 2 }));
      else if (n.children.length) walk(n);
      else { const x = n.textContent.trim(); if (x) blocks.push({ text: x }); }
    }
  };
  walk(dom.body);
  return blocks;
}
function markdownToBlocks(md) {
  const inline = s => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1').replace(/\[(.+?)\]\(.+?\)/g, '$1');
  return md.split(/\r?\n/).map(l => {
    let m;
    if ((m = l.match(/^(#{1,6})\s+(.*)/))) return { text: inline(m[2]), size: [22, 18, 15, 13, 12, 11][m[1].length - 1], bold: true, before: 8, after: 6 };
    if ((m = l.match(/^\s*[-*+]\s+(.*)/))) return { text: '• ' + inline(m[1]), indent: 14, after: 2 };
    if ((m = l.match(/^\s*(\d+)\.\s+(.*)/))) return { text: `${m[1]}. ${inline(m[2])}`, indent: 14, after: 2 };
    return { text: inline(l), after: l.trim() ? 4 : 6 };
  });
}

/* ---------- PDF text extraction ---------- */
async function pdfPages(file) {
  const pdf = await pdfjsDoc(file);
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str && !it.hasEOL) continue;
      const y = Math.round(it.transform[5]);
      let row = rows.find(r => Math.abs(r.y - y) < 3);
      if (!row) rows.push(row = { y, items: [] });
      row.items.push(it);
    }
    rows.sort((a, b) => b.y - a.y);
    pages.push(rows.map(r => {
      r.items.sort((a, b) => a.transform[4] - b.transform[4]);
      let s = '', end = null;
      for (const it of r.items) {
        if (end !== null && it.transform[4] - end > 1.5 && !s.endsWith(' ')) s += ' ';
        s += it.str; end = it.transform[4] + it.width;
      }
      return s.trimEnd();
    }).filter(Boolean));
  }
  return pages;
}

/* ---------- tool registry ---------- */
const imgAccept = '.jpg,.jpeg,.png,.webp,.gif,.bmp';
const sheetAccept = '.xlsx,.xls,.csv,.ods,.tsv,.json';
const rangeOpt = (label = 'Pages (e.g. 1-3,5; blank = all)') => ({ id: 'pages', label, type: 'text', placeholder: 'all pages' });
const posOpt = { id: 'pos', label: 'Position', type: 'select', options: POS, default: 'bottom-right' };

const TOOLS = [
  /* ===== converters ===== */
  { id: 'img2pdf', group: 'convert', icon: '🖼️', title: 'Images → PDF', desc: 'JPG, PNG, WebP, GIF, BMP into one PDF.', accept: imgAccept, multiple: true,
    options: [{ id: 'size', label: 'Page size', type: 'select', options: ['Fit to image', 'A4', 'Letter'], default: 'A4' }, { id: 'margin', label: 'Margin (pt)', type: 'number', default: 20 }],
    async run(files, o) {
      const doc = await PDFDocument.create();
      for (const f of files) {
        const img = await embedImage(doc, f);
        if (o.size === 'Fit to image') { doc.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height }); continue; }
        const [pw, ph] = o.size === 'Letter' ? [612, 792] : [595, 842];
        const page = doc.addPage([pw, ph]), m = +o.margin || 0;
        const s = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height, 1e9);
        const w = img.width * s, h = img.height * s;
        page.drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
      }
      return [ok('images.pdf', blobOf(await doc.save(), PDF))];
    } },
  { id: 'pdf2img', group: 'convert', icon: '📷', title: 'PDF → Images', desc: 'Every page as PNG or JPG (zipped).', accept: '.pdf',
    options: [{ id: 'fmt', label: 'Format', type: 'select', options: ['png', 'jpg'], default: 'png' }, { id: 'scale', label: 'Scale (1 = 72 dpi, 2 = 144 dpi)', type: 'number', default: 2 }, rangeOpt()],
    async run(files, o) {
      const pdf = await pdfjsDoc(files[0]), idx = parseRanges(o.pages, pdf.numPages), out = [];
      for (const i of idx) {
        const page = await pdf.getPage(i + 1), vp = page.getViewport({ scale: +o.scale || 2 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        out.push(ok(`${base(files[0].name)}-p${i + 1}.${o.fmt}`, await canvasBlob(c, o.fmt === 'png' ? 'image/png' : 'image/jpeg', 0.92)));
      }
      return out.length === 1 ? out : [ok(`${base(files[0].name)}-images.zip`, await zipOf(out))];
    } },
  { id: 'docx2pdf', group: 'convert', icon: '📄', title: 'Word (DOCX) → PDF', desc: 'Text, headings, lists and tables to a searchable PDF.', accept: '.docx',
    async run(files) {
      const { value } = await mammoth.convertToHtml({ arrayBuffer: await buf(files[0]) });
      return [ok(base(files[0].name) + '.pdf', blobOf(await textToPdf(htmlToBlocks(value)), PDF))];
    } },
  { id: 'txt2pdf', group: 'convert', icon: '📝', title: 'Text / Markdown / HTML → PDF', desc: '.txt, .md, .html files into a PDF.', accept: '.txt,.md,.markdown,.html,.htm,.log,.csv',
    async run(files) {
      const f = files[0], t = await f.text(), e = ext(f.name);
      const blocks = e === 'md' || e === 'markdown' ? markdownToBlocks(t) : e === 'html' || e === 'htm' ? htmlToBlocks(t) : [{ text: t, size: 10 }];
      return [ok(base(f.name) + '.pdf', blobOf(await textToPdf(blocks, { mono: !['md', 'markdown', 'html', 'htm'].includes(e) }), PDF))];
    } },
  { id: 'pdf2docx', group: 'convert', icon: '📃', title: 'PDF → Word (DOCX)', desc: 'Extract the text of a PDF into an editable .docx.', accept: '.pdf',
    async run(files) {
      const pages = await pdfPages(files[0]);
      const { Document, Packer, Paragraph, TextRun } = docx;
      const children = [];
      pages.forEach((lines, i) => {
        lines.forEach((l, j) => children.push(new Paragraph({ children: [new TextRun({ text: l, break: 0 })], pageBreakBefore: i > 0 && j === 0 })));
      });
      const d = new Document({ sections: [{ children: children.length ? children : [new Paragraph('')] }] });
      return [ok(base(files[0].name) + '.docx', await Packer.toBlob(d))];
    } },
  { id: 'pdf2txt', group: 'convert', icon: '🔤', title: 'PDF → Text', desc: 'Pull all the text out of a PDF.', accept: '.pdf',
    async run(files) {
      const pages = await pdfPages(files[0]);
      return [ok(base(files[0].name) + '.txt', new Blob([pages.map((p, i) => `--- Page ${i + 1} ---\n` + p.join('\n')).join('\n\n')], { type: 'text/plain' }))];
    } },
  { id: 'docx2html', group: 'convert', icon: '🌐', title: 'Word (DOCX) → HTML / Text', desc: 'Convert a .docx to clean HTML or plain text.', accept: '.docx',
    options: [{ id: 'to', label: 'Output', type: 'select', options: ['html', 'txt'], default: 'html' }],
    async run(files, o) {
      const ab = await buf(files[0]);
      if (o.to === 'txt') return [ok(base(files[0].name) + '.txt', new Blob([(await mammoth.extractRawText({ arrayBuffer: ab })).value], { type: 'text/plain' }))];
      const html = `<!doctype html><meta charset="utf-8"><body>${(await mammoth.convertToHtml({ arrayBuffer: ab })).value}`;
      return [ok(base(files[0].name) + '.html', new Blob([html], { type: 'text/html' }))];
    } },
  { id: 'sheet2pdf', group: 'convert', icon: '📊', title: 'Excel / CSV → PDF', desc: 'Spreadsheet sheets as printable PDF tables.', accept: sheetAccept,
    async run(files) {
      const wb = XLSX.read(await buf(files[0]), { type: 'array' });
      const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const W = 842, H = 595, M = 30, fs = 8, rowH = 13;
      const safe = (s, f) => [...String(s ?? '')].map(c => { try { f.encodeText(c); return c; } catch { return '?'; } }).join('');
      for (const name of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });
        if (!rows.length) continue;
        const cols = Math.max(...rows.map(r => r.length));
        const lens = Array.from({ length: cols }, (_, c) => Math.min(40, Math.max(4, ...rows.slice(0, 200).map(r => String(r[c] ?? '').length))));
        const total = lens.reduce((a, b) => a + b, 0), avail = W - 2 * M;
        const widths = lens.map(l => Math.max(24, l / total * avail));
        let page = doc.addPage([W, H]), y = H - M;
        page.drawText(safe(name, bold), { x: M, y: y - 10, size: 11, font: bold }); y -= 24;
        rows.forEach((r, ri) => {
          if (y - rowH < M) { page = doc.addPage([W, H]); y = H - M; }
          let x = M;
          for (let c = 0; c < cols; c++) {
            let t = safe(r[c], font); const f = ri === 0 ? bold : font;
            while (t.length > 1 && f.widthOfTextAtSize(t, fs) > widths[c] - 4) t = t.slice(0, -1);
            page.drawText(t, { x: x + 2, y: y - 9, size: fs, font: f });
            x += widths[c];
          }
          page.drawLine({ start: { x: M, y: y - rowH + 2 }, end: { x: M + avail, y: y - rowH + 2 }, thickness: 0.3, color: rgb(.8, .8, .8) });
          y -= rowH;
        });
      }
      if (!doc.getPageCount()) throw new Error('The spreadsheet is empty.');
      return [ok(base(files[0].name) + '.pdf', blobOf(await doc.save(), PDF))];
    } },
  { id: 'sheetconv', group: 'convert', icon: '🔁', title: 'Spreadsheet converter', desc: 'XLSX ⇄ CSV ⇄ JSON ⇄ HTML ⇄ ODS.', accept: sheetAccept,
    options: [{ id: 'to', label: 'Convert to', type: 'select', options: ['xlsx', 'csv', 'json', 'html', 'ods', 'tsv'], default: 'csv' }],
    async run(files, o) {
      const f = files[0], isJson = ext(f.name) === 'json';
      let wb;
      if (isJson) { const rows = JSON.parse(await f.text()); wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(Array.isArray(rows) ? rows : [rows]), 'Sheet1'); }
      else wb = XLSX.read(await buf(f), { type: 'array' });
      const first = wb.Sheets[wb.SheetNames[0]];
      const name = base(f.name) + '.' + o.to;
      if (o.to === 'csv') return [ok(name, new Blob([XLSX.utils.sheet_to_csv(first)], { type: 'text/csv' }))];
      if (o.to === 'tsv') return [ok(name, new Blob([XLSX.utils.sheet_to_csv(first, { FS: '\t' })], { type: 'text/tab-separated-values' }))];
      if (o.to === 'json') return [ok(name, new Blob([JSON.stringify(XLSX.utils.sheet_to_json(first), null, 2)], { type: 'application/json' }))];
      if (o.to === 'html') return [ok(name, new Blob([XLSX.utils.sheet_to_html(first)], { type: 'text/html' }))];
      return [ok(name, new Blob([XLSX.write(wb, { bookType: o.to, type: 'array' })]))];
    } },
  { id: 'imgconv', group: 'convert', icon: '🎨', title: 'Image converter & resizer', desc: 'Convert between PNG, JPG and WebP; shrink big photos.', accept: imgAccept, multiple: true,
    options: [{ id: 'to', label: 'Convert to', type: 'select', options: ['jpg', 'png', 'webp'], default: 'jpg' }, { id: 'maxw', label: 'Max width px (0 = keep)', type: 'number', default: 0 }, { id: 'q', label: 'Quality (0.1-1)', type: 'number', default: 0.9 }],
    async run(files, o) {
      const out = [];
      for (const f of files) {
        const img = await loadImage(f), s = +o.maxw > 0 && img.naturalWidth > +o.maxw ? +o.maxw / img.naturalWidth : 1;
        const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
        const ctx = c.getContext('2d');
        if (o.to === 'jpg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
        ctx.drawImage(img, 0, 0, c.width, c.height);
        out.push(ok(`${base(f.name)}.${o.to}`, await canvasBlob(c, { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[o.to], +o.q || 0.9)));
      }
      return out.length > 1 ? [ok('converted-images.zip', await zipOf(out))] : out;
    } },

  /* ===== PDF editors ===== */
  { id: 'merge', group: 'edit', icon: '🧩', title: 'Merge PDFs', desc: 'Combine several PDFs into one, in the order listed.', accept: '.pdf', multiple: true, min: 2,
    async run(files) {
      const out = await PDFDocument.create();
      for (const f of files) { const d = await loadPdf(f); (await out.copyPages(d, d.getPageIndices())).forEach(p => out.addPage(p)); }
      return [ok('merged.pdf', blobOf(await out.save(), PDF))];
    } },
  { id: 'split', group: 'edit', icon: '✂️', title: 'Split PDF', desc: 'One file per page, or per page range.', accept: '.pdf',
    options: [{ id: 'ranges', label: 'Ranges, one file each (e.g. 1-3,4-6). Blank = every page', type: 'text', placeholder: 'every page' }],
    async run(files, o) {
      const src = await loadPdf(files[0]), n = src.getPageCount();
      const groups = o.ranges.trim() ? o.ranges.split(',').map(r => parseRanges(r, n)) : [...Array(n).keys()].map(i => [i]);
      const out = [];
      for (const g of groups) {
        const d = await PDFDocument.create(); (await d.copyPages(src, g)).forEach(p => d.addPage(p));
        out.push(ok(`${base(files[0].name)}-${g.length > 1 ? `${g[0] + 1}-${g[g.length - 1] + 1}` : g[0] + 1}.pdf`, blobOf(await d.save(), PDF)));
      }
      return out.length === 1 ? out : [ok(`${base(files[0].name)}-split.zip`, await zipOf(out))];
    } },
  { id: 'extract', group: 'edit', icon: '📑', title: 'Extract pages', desc: 'Keep only the pages you pick.', accept: '.pdf', options: [{ ...rangeOpt('Pages to keep (e.g. 2,4-6)'), required: true }],
    async run(files, o) {
      const src = await loadPdf(files[0]), d = await PDFDocument.create();
      (await d.copyPages(src, parseRanges(o.pages, src.getPageCount()))).forEach(p => d.addPage(p));
      return [ok(base(files[0].name) + '-extract.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'delete', group: 'edit', icon: '🗑️', title: 'Delete pages', desc: 'Remove pages from a PDF.', accept: '.pdf', options: [{ ...rangeOpt('Pages to delete (e.g. 1,3-4)'), required: true }],
    async run(files, o) {
      const d = await loadPdf(files[0]);
      [...new Set(parseRanges(o.pages, d.getPageCount()))].sort((a, b) => b - a).forEach(i => d.removePage(i));
      if (!d.getPageCount()) throw new Error('That would delete every page.');
      return [ok(base(files[0].name) + '-edited.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'rotate', group: 'edit', icon: '🔄', title: 'Rotate pages', desc: 'Rotate all or selected pages.', accept: '.pdf',
    options: [{ id: 'deg', label: 'Rotate clockwise', type: 'select', options: ['90', '180', '270'], default: '90' }, rangeOpt()],
    async run(files, o) {
      const d = await loadPdf(files[0]), pages = d.getPages();
      parseRanges(o.pages, pages.length).forEach(i => pages[i].setRotation(degrees((pages[i].getRotation().angle + +o.deg) % 360)));
      return [ok(base(files[0].name) + '-rotated.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'reorder', group: 'edit', icon: '🔀', title: 'Reorder pages', desc: 'Type the new page order, e.g. 3,1,2.', accept: '.pdf', options: [{ id: 'order', label: 'New order (e.g. 3,1,2 or 5-1)', type: 'text', required: true }],
    async run(files, o) {
      const src = await loadPdf(files[0]), n = src.getPageCount();
      const order = o.order.split(',').flatMap(p => { const m = p.trim().match(/^(\d+)-(\d+)$/); if (m) { const a = +m[1], b = +m[2], r = []; for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1) r.push(i - 1); return r; } return parseRanges(p, n); });
      if (order.some(i => i < 0 || i >= n)) throw new Error(`Pages must be between 1 and ${n}.`);
      const d = await PDFDocument.create(); (await d.copyPages(src, order)).forEach(p => d.addPage(p));
      return [ok(base(files[0].name) + '-reordered.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'watermark', group: 'edit', icon: '💧', title: 'Add watermark', desc: 'Diagonal text watermark on every page.', accept: '.pdf',
    options: [{ id: 'text', label: 'Text', type: 'text', default: 'CONFIDENTIAL' }, { id: 'size', label: 'Font size', type: 'number', default: 60 }, { id: 'color', label: 'Colour', type: 'color', default: '#888888' }, { id: 'opacity', label: 'Opacity (0-1)', type: 'number', default: 0.25 }],
    async run(files, o) {
      const d = await loadPdf(files[0]), font = await d.embedFont(StandardFonts.HelveticaBold), size = +o.size || 60;
      for (const p of d.getPages()) {
        const { width, height } = p.getSize(), tw = font.widthOfTextAtSize(o.text, size), a = Math.PI / 4;
        p.drawText(o.text, { x: width / 2 - (tw / 2) * Math.cos(a), y: height / 2 - (tw / 2) * Math.sin(a), size, font, color: hexColor(o.color), opacity: +o.opacity || 0.25, rotate: degrees(45) });
      }
      return [ok(base(files[0].name) + '-watermarked.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'pagenums', group: 'edit', icon: '🔢', title: 'Add page numbers', desc: 'Number every page.', accept: '.pdf',
    options: [{ id: 'fmt', label: 'Format ({n} and {total})', type: 'text', default: 'Page {n} of {total}' }, posOpt, { id: 'size', label: 'Font size', type: 'number', default: 10 }],
    async run(files, o) {
      const d = await loadPdf(files[0]), font = await d.embedFont(StandardFonts.Helvetica), size = +o.size || 10, pages = d.getPages();
      pages.forEach((p, i) => {
        const t = o.fmt.replace('{n}', i + 1).replace('{total}', pages.length), w = font.widthOfTextAtSize(t, size), { width, height } = p.getSize();
        const { x, y } = spot(o.pos, width, height, w, size);
        p.drawText(t, { x, y, size, font, color: rgb(.2, .2, .2) });
      });
      return [ok(base(files[0].name) + '-numbered.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'addtext', group: 'edit', icon: '🔤', title: 'Add text', desc: 'Stamp text on selected pages.', accept: '.pdf',
    options: [{ id: 'text', label: 'Text', type: 'text', required: true }, posOpt, { id: 'size', label: 'Font size', type: 'number', default: 14 }, { id: 'color', label: 'Colour', type: 'color', default: '#000000' }, rangeOpt()],
    async run(files, o) {
      const d = await loadPdf(files[0]), font = await d.embedFont(StandardFonts.Helvetica), size = +o.size || 14, pages = d.getPages();
      parseRanges(o.pages, pages.length).forEach(i => {
        const p = pages[i], { width, height } = p.getSize(), w = font.widthOfTextAtSize(o.text, size), { x, y } = spot(o.pos, width, height, w, size);
        p.drawText(o.text, { x, y, size, font, color: hexColor(o.color) });
      });
      return [ok(base(files[0].name) + '-text.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'addimage', group: 'edit', icon: '🏷️', title: 'Add image / logo', desc: 'Place an image or logo on pages.', accept: '.pdf',
    options: [{ id: 'img', label: 'Image (PNG/JPG)', type: 'file', accept: imgAccept, required: true }, posOpt, { id: 'wpct', label: 'Width (% of page)', type: 'number', default: 25 }, rangeOpt()],
    async run(files, o) {
      const d = await loadPdf(files[0]), img = await embedImage(d, o.img), pages = d.getPages();
      parseRanges(o.pages, pages.length).forEach(i => {
        const p = pages[i], { width, height } = p.getSize(), w = width * (+o.wpct || 25) / 100, h = w * img.height / img.width, { x, y } = spot(o.pos, width, height, w, h);
        p.drawImage(img, { x, y, width: w, height: h });
      });
      return [ok(base(files[0].name) + '-image.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'sign', group: 'edit', icon: '✍️', title: 'Sign PDF', desc: 'Draw your signature and place it on a page.', accept: '.pdf',
    options: [{ id: 'sig', label: 'Draw signature', type: 'sigpad', required: true }, posOpt, { id: 'wpct', label: 'Width (% of page)', type: 'number', default: 22 }, { id: 'pages', label: 'Page (blank = last page)', type: 'text', placeholder: 'last page' }],
    async run(files, o) {
      const d = await loadPdf(files[0]), pages = d.getPages(), img = await d.embedPng(new Uint8Array(await o.sig.arrayBuffer()));
      parseRanges(o.pages || String(pages.length), pages.length).forEach(i => {
        const p = pages[i], { width, height } = p.getSize(), w = width * (+o.wpct || 22) / 100, h = w * img.height / img.width, { x, y } = spot(o.pos, width, height, w, h, 48);
        p.drawImage(img, { x, y, width: w, height: h });
      });
      return [ok(base(files[0].name) + '-signed.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'metadata', group: 'edit', icon: 'ℹ️', title: 'Edit metadata', desc: 'Change or strip title, author, subject, keywords.', accept: '.pdf',
    options: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'author', label: 'Author', type: 'text' }, { id: 'subject', label: 'Subject', type: 'text' }, { id: 'keywords', label: 'Keywords (comma separated)', type: 'text' }],
    async run(files, o) {
      const d = await loadPdf(files[0]);
      d.setTitle(o.title); d.setAuthor(o.author); d.setSubject(o.subject); d.setKeywords(o.keywords.split(',').map(s => s.trim()).filter(Boolean));
      d.setProducer('DocForge'); d.setCreator('DocForge');
      return [ok(base(files[0].name) + '-meta.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'compress', group: 'edit', icon: '🗜️', title: 'Compress PDF', desc: 'Shrink scanned/image-heavy PDFs (pages become images).', accept: '.pdf',
    options: [{ id: 'q', label: 'JPEG quality (0.1-1)', type: 'number', default: 0.6 }, { id: 'scale', label: 'Resolution scale', type: 'number', default: 1.3 }],
    async run(files, o) {
      const pdf = await pdfjsDoc(files[0]), out = await PDFDocument.create();
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i), vp = page.getViewport({ scale: +o.scale || 1.3 }), base1 = page.getViewport({ scale: 1 });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        const jpg = await out.embedJpg(new Uint8Array(await (await canvasBlob(c, 'image/jpeg', +o.q || 0.6)).arrayBuffer()));
        out.addPage([base1.width, base1.height]).drawImage(jpg, { x: 0, y: 0, width: base1.width, height: base1.height });
      }
      const res = await out.save();
      if (res.length >= files[0].size) return [ok(base(files[0].name) + '-compressed.pdf', files[0]), 'Could not make it smaller; original returned.'];
      return [ok(base(files[0].name) + '-compressed.pdf', blobOf(res, PDF)), `${(files[0].size / 1024).toFixed(0)} KB → ${(res.length / 1024).toFixed(0)} KB`];
    } },
];
