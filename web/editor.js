/* DocForge visual PDF editor: pages on screen, click to edit/add text, draw, highlight, white-out, redact, images, signatures, page tools. */
const { LineCapStyle } = PDFLib;
const PDFED = (() => {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const FONTS = {
    Helvetica: { css: 'Helvetica, Arial, sans-serif', std: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'] },
    Times: { css: '"Times New Roman", Times, serif', std: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'] },
    Courier: { css: '"Courier New", Courier, monospace', std: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] },
  };
  const BASE = 0.945, LH = 1.2; // baseline offset and line-height as fractions of font size
  const RECTS = ['rect', 'ellipse', 'whiteout', 'redact', 'highlight'], LINES = ['line', 'arrow'];
  const el = (tag, props = {}, ...kids) => h(tag, props, ...kids);
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const hexRgb = c => hexColor(c);

  function mount(panel, api) {
    const S = { pdf: null, bytes: null, name: 'document', pages: [], pp: {}, imgs: {}, tool: 'select', sel: null, editing: null, z: 1.2, hist: [], fut: [], uid: 1, iuid: 1, nameBase: 'document',
      props: { color: '#d00000', size: 14, font: 'Helvetica', bold: false, italic: false, width: 2, fill: '' }, lines: {} };
    const root = el('div', { className: 'ped' }), tb = el('div', { className: 'tb1' }), pbar = el('div', { className: 'tb2' }), body = el('div', { className: 'pbody' }), side = el('div', { className: 'pside' }), view = el('div', { className: 'pview' }), status = el('div', { className: 'pstat', textContent: 'Open a PDF to start.' });
    const fileIn = el('input', { type: 'file', accept: '.pdf', hidden: true }), imgIn = el('input', { type: 'file', accept: imgAccept, hidden: true });
    body.append(side, view); root.append(tb, pbar, body, status, fileIn, imgIn); panel.append(root);
    panel.parentElement.classList.add('full');

    /* ---------- toolbar ---------- */
    const TOOLS_UI = [['select', '↖', 'Select / move'], ['text', 'T', 'Add text'], ['edit', '✎', 'Edit existing text'], ['highlight', '🖍', 'Highlight'], ['pen', '✏️', 'Draw'], ['rect', '▭', 'Rectangle'], ['ellipse', '◯', 'Ellipse'], ['line', '╱', 'Line'], ['arrow', '➜', 'Arrow'], ['whiteout', '⬜', 'White-out'], ['redact', '⬛', 'Redact (black box)'], ['image', '🖼', 'Insert image'], ['sign', '✍', 'Signature']];
    const toolBtns = {};
    const btn = (label, title, fn, cls = '') => el('button', { className: 'pb ' + cls, textContent: label, title, onclick: fn });
    tb.append(btn('📂 Open', 'Open a PDF', () => fileIn.click()), btn('🆕', 'Start a blank document', () => newBlank()));
    TOOLS_UI.forEach(([id, ic, tip]) => { const b = btn(ic, tip, () => setTool(id)); toolBtns[id] = b; tb.append(b); });
    tb.append(btn('↶', 'Undo (Ctrl+Z)', () => undo()), btn('↷', 'Redo (Ctrl+Y)', () => redo()), btn('－', 'Zoom out', () => zoom(-0.15)), btn('＋', 'Zoom in', () => zoom(0.15)), btn('Fit', 'Fit width', () => fit()), btn('▤', 'Show/hide page thumbnails', () => side.classList.toggle('hide')));
    const saveBtn = btn('💾 Save PDF', 'Download the edited PDF', () => save(), 'primary'); tb.append(saveBtn);
    const colorIn = el('input', { type: 'color', value: S.props.color, title: 'Colour', oninput: () => setProp('color', colorIn.value) });
    const fillIn = el('input', { type: 'color', value: '#ffffff', title: 'Fill colour', oninput: () => setProp('fill', fillIn.value) });
    const noFill = btn('no fill', 'Remove fill', () => setProp('fill', ''), 'sm');
    const sizeIn = el('input', { type: 'number', min: 4, max: 200, value: S.props.size, title: 'Font size', oninput: () => setProp('size', +sizeIn.value || 12) });
    const fontSel = el('select', { title: 'Font', onchange: () => setProp('font', fontSel.value) }); Object.keys(FONTS).forEach(f => fontSel.append(el('option', { value: f, textContent: f })));
    const boldB = btn('B', 'Bold', () => { setProp('bold', !S.props.bold); boldB.classList.toggle('on', S.props.bold); }, 'sm'), italB = btn('I', 'Italic', () => { setProp('italic', !S.props.italic); italB.classList.toggle('on', S.props.italic); }, 'sm');
    const widthIn = el('input', { type: 'number', min: 1, max: 30, value: S.props.width, title: 'Line width', oninput: () => setProp('width', +widthIn.value || 1) });
    const delB = btn('🗑 Delete', 'Delete selected (Del)', () => delSel(), 'sm');
    pbar.append(el('span', { textContent: 'Colour' }), colorIn, el('span', { textContent: 'Fill' }), fillIn, noFill, el('span', { textContent: 'Size' }), sizeIn, fontSel, boldB, italB, el('span', { textContent: 'Line' }), widthIn, delB);

    function setTool(t) {
      if (t === 'image') { imgIn.click(); return; }
      if (t === 'sign') { signDialog(); return; }
      S.tool = t; S.editing = null; Object.entries(toolBtns).forEach(([k, b]) => b.classList.toggle('on', k === t)); view.dataset.tool = t;
      if (t !== 'select') { S.sel = null; } status.textContent = { text: 'Click on the page to place text.', edit: 'Click any existing text to edit it.', highlight: 'Drag over text to highlight.', pen: 'Draw with finger or mouse.', whiteout: 'Drag to cover content with a white box.', redact: 'Drag to black out content (made permanent on save).', select: 'Click an item to select, drag to move. Double-click text to edit.' }[t] || 'Drag on the page to draw.';
      refreshAll();
    }

    /* ---------- history ---------- */
    const snap = () => JSON.stringify(S.pages.map(e => ({ id: e.id, src: e.src, rot: e.rot, blank: e.blank, anns: e.anns })));
    function push() { S.hist.push(snap()); if (S.hist.length > 80) S.hist.shift(); S.fut = []; }
    async function restore(js) { S.pages = JSON.parse(js); S.sel = null; S.editing = null; await prepare(); renderAll(); }
    async function undo() { if (S.hist.length < 2) return; S.fut.push(S.hist.pop()); await restore(S.hist[S.hist.length - 1]); }
    async function redo() { if (!S.fut.length) return; const js = S.fut.pop(); S.hist.push(js); await restore(js); }

    /* ---------- loading ---------- */
    async function newBlank() { const d = await PDFDocument.create(); d.addPage([595, 842]); S.nameBase = 'blank'; await loadBytes(await d.save()); }
    fileIn.onchange = async () => { const f = fileIn.files[0]; if (!f) return; S.nameBase = base(f.name); status.textContent = 'Opening…'; try { await loadBytes(await (await snapshot(f)).arrayBuffer()); } catch (e) { status.textContent = 'Could not open that PDF: ' + e.message; } fileIn.value = ''; };
    async function loadBytes(ab) {
      S.bytes = ab; S.pdf = await pdfjsLib.getDocument({ data: new Uint8Array(ab.slice(0)) }).promise; S.pp = {}; S.imgs = {}; S.lines = {};
      S.pages = []; for (let i = 0; i < S.pdf.numPages; i++) S.pages.push({ id: S.uid++, src: i, rot: 0, blank: null, anns: [] });
      await prepare(); S.hist = []; S.fut = []; push(); S.sel = null; S.editing = null; fit(true); renderAll(); setTool('select');
      status.textContent = `${S.pages.length} page(s). Pick a tool above. Nothing leaves your device.`;
    }
    async function ppage(i) { return S.pp[i] || (S.pp[i] = await S.pdf.getPage(i + 1)); }
    const totalRot = (e, p) => ((p.rotate + e.rot) % 360 + 360) % 360;
    async function prepare() {
      for (const e of S.pages) { if (e.blank) { e.w = e.blank.w; e.h = e.blank.h; continue; } const p = await ppage(e.src), vp = p.getViewport({ scale: 1, rotation: totalRot(e, p) }); e.w = vp.width; e.h = vp.height; }
    }
    function fit(silent) { const maxW = Math.max(...S.pages.map(e => e.w || 595)); S.z = Math.max(0.4, Math.min(1.6, (view.clientWidth - 28) / maxW)); if (!silent) renderAll(); }
    function zoom(d) { S.z = Math.max(0.4, Math.min(3, S.z + d)); renderAll(); }

    /* ---------- rendering ---------- */
    const io = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting && !en.target._drawn) renderCanvas(en.target._e, en.target); }), { root: view, rootMargin: '600px' });
    function renderAll() {
      io.disconnect(); view.innerHTML = '';
      S.pages.forEach((e, i) => {
        const pg = el('div', { className: 'pg' }); pg.style.width = e.w * S.z + 'px'; pg.style.height = e.h * S.z + 'px'; pg._e = e; e.pg = pg;
        const cv = el('canvas'); pg.append(cv); const ov = el('div', { className: 'ov' }); pg.append(ov); e.ov = ov; pg._cv = cv;
        pg.append(el('div', { className: 'pno', textContent: i + 1 })); view.append(pg); io.observe(pg); drawOverlay(e); wireOverlay(e);
      });
      renderThumbs();
    }
    async function renderCanvas(e, pg) {
      pg._drawn = true; const cv = pg._cv, dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(e.w * S.z * dpr); cv.height = Math.round(e.h * S.z * dpr); cv.style.width = e.w * S.z + 'px'; cv.style.height = e.h * S.z + 'px'; const ctx = cv.getContext('2d', { willReadFrequently: true });
      if (e.blank) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); return; }
      const p = await ppage(e.src), vp = p.getViewport({ scale: S.z * dpr, rotation: totalRot(e, p) });
      try { await p.render({ canvasContext: ctx, viewport: vp }).promise; } catch (er) { if (er && er.name !== 'RenderingCancelledException') console.error(er); }
    }
    let thumbToken = 0;
    async function renderThumbs() {
      const tk = ++thumbToken; side.innerHTML = '';
      for (let i = 0; i < S.pages.length; i++) {
        const e = S.pages[i], c = el('canvas'), box = el('div', { className: 'th' });
        const ops = el('div', { className: 'tops' }, btn('↑', 'Move up', () => movePage(i, -1), 'sm'), btn('↓', 'Move down', () => movePage(i, 1), 'sm'), btn('⟳', 'Rotate', () => rotPage(i), 'sm'), btn('⧉', 'Duplicate', () => dupPage(i), 'sm'), btn('＋', 'Insert blank page after', () => blankAfter(i), 'sm'), btn('🗑', 'Delete page', () => delPage(i), 'sm'));
        c.onclick = () => e.pg && e.pg.scrollIntoView({ behavior: 'smooth', block: 'start' }); box.append(c, el('div', { className: 'tn', textContent: String(i + 1) }), ops); side.append(box);
        const sc = 110 / e.w; c.width = Math.round(e.w * sc); c.height = Math.round(e.h * sc); const x = c.getContext('2d');
        if (e.blank) { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); } else { const p = await ppage(e.src); if (tk !== thumbToken) return; try { await p.render({ canvasContext: x, viewport: p.getViewport({ scale: sc, rotation: totalRot(e, p) }) }).promise; } catch { } }
      }
    }
    async function movePage(i, d) { const j = i + d; if (j < 0 || j >= S.pages.length) return; [S.pages[i], S.pages[j]] = [S.pages[j], S.pages[i]]; push(); renderAll(); }
    async function rotPage(i) { S.pages[i].rot = (S.pages[i].rot + 90) % 360; S.pages[i].anns = []; push(); await prepare(); renderAll(); status.textContent = 'Rotating a page removes edits on that page.'; }
    async function dupPage(i) { const e = JSON.parse(JSON.stringify(S.pages[i], (k, v) => (k === 'pg' || k === 'ov' ? undefined : v))); e.id = S.uid++; e.anns.forEach(a => a.id = S.uid++); S.pages.splice(i + 1, 0, e); push(); await prepare(); renderAll(); }
    async function blankAfter(i) { const e = S.pages[i]; S.pages.splice(i + 1, 0, { id: S.uid++, src: 0, rot: 0, blank: { w: e.w, h: e.h }, anns: [] }); push(); await prepare(); renderAll(); }
    async function delPage(i) { if (S.pages.length < 2) { status.textContent = 'A PDF needs at least one page.'; return; } S.pages.splice(i, 1); push(); await prepare(); renderAll(); }

    /* ---------- annotations ---------- */
    const pageOf = a => S.pages.find(e => e.anns.includes(a));
    function drawOverlay(e) {
      const ov = e.ov; if (!ov) return; ov.innerHTML = ''; const z = S.z, sv = svg('svg', { width: e.w * z, height: e.h * z, class: 'osv' }); ov.append(sv);
      for (const a of e.anns) {
        const sel = S.sel === a; let d;
        if (a.type === 'text') {
          d = el('div', { className: 'ann at' + (sel ? ' sel' : '') + (S.editing === a ? ' editing' : '') }); const f = FONTS[a.font] || FONTS.Helvetica;
          Object.assign(d.style, { left: a.x * z + 'px', top: a.y * z + 'px', fontSize: a.size * z + 'px', color: a.color, fontFamily: f.css, fontWeight: a.bold ? '700' : '400', fontStyle: a.italic ? 'italic' : 'normal' });
          d.textContent = a.text; d.contentEditable = S.editing === a ? 'true' : 'false'; d.spellcheck = false;
          d.oninput = () => { a.text = d.innerText.replace(/\n$/, ''); }; d.onblur = () => { if (S.editing === a) { S.editing = null; if (!a.text.trim()) { e.anns.splice(e.anns.indexOf(a), 1); S.sel = null; } push(); drawOverlay(e); } };
        } else if (RECTS.includes(a.type)) {
          d = el('div', { className: 'ann sh' + (sel ? ' sel' : '') }); Object.assign(d.style, { left: a.x * z + 'px', top: a.y * z + 'px', width: a.w * z + 'px', height: a.h * z + 'px' });
          if (a.type === 'whiteout') d.style.background = a.fill || '#fff'; else if (a.type === 'redact') d.style.background = '#000'; else if (a.type === 'highlight') { d.style.background = a.color || '#ffe600'; d.style.opacity = '.4'; }
          else { d.style.border = `${a.width * z}px solid ${a.color}`; d.style.background = a.fill || 'transparent'; if (a.type === 'ellipse') d.style.borderRadius = '50%'; }
          if (sel) { const hd = el('div', { className: 'hnd' }); hd.onpointerdown = ev => startResize(ev, e, a); d.append(hd); }
        } else if (a.type === 'image') {
          d = el('div', { className: 'ann sh' + (sel ? ' sel' : '') }); Object.assign(d.style, { left: a.x * z + 'px', top: a.y * z + 'px', width: a.w * z + 'px', height: a.h * z + 'px' }); const im = el('img', { src: S.imgs[a.img], draggable: false }); im.style.cssText = 'width:100%;height:100%;display:block;pointer-events:none'; d.append(im);
          if (sel) { const hd = el('div', { className: 'hnd' }); hd.onpointerdown = ev => startResize(ev, e, a); d.append(hd); }
        } else {
          const g = svg('g', { class: 'vec' + (sel ? ' sel' : '') }); let pts;
          if (a.type === 'pen') pts = a.pts.map(p => `${p[0] * z},${p[1] * z}`).join(' '); else pts = `${a.x1 * z},${a.y1 * z} ${a.x2 * z},${a.y2 * z}`;
          if (sel) g.append(svg('polyline', { points: pts, fill: 'none', stroke: '#4f46e5', 'stroke-opacity': .35, 'stroke-width': a.width * z + 8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
          g.append(svg('polyline', { points: pts, fill: 'none', stroke: a.color, 'stroke-width': a.width * z, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
          if (a.type === 'arrow') { const [p, q] = arrowHead(a); g.append(svg('polyline', { points: `${p[0] * z},${p[1] * z} ${a.x2 * z},${a.y2 * z} ${q[0] * z},${q[1] * z}`.replace(/(\d)(?= )/g, '$1'), fill: 'none', stroke: a.color, 'stroke-width': a.width * z, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })); }
          g.append(svg('polyline', { points: pts, fill: 'none', stroke: 'transparent', 'stroke-width': Math.max(14, a.width * z + 10), class: 'hit' })); sv.append(g); g.onpointerdown = ev => annDown(ev, e, a); continue;
        }
        d.onpointerdown = ev => annDown(ev, e, a); ov.append(d);
        if (S.editing === a) setTimeout(() => { d.focus(); const r = document.createRange(); r.selectNodeContents(d); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, 0);
      }
    }
    function arrowHead(a) { const ang = Math.atan2(a.y2 - a.y1, a.x2 - a.x1), L = 10 + a.width * 2, k = 0.5; return [[a.x2 - L * Math.cos(ang - k), a.y2 - L * Math.sin(ang - k)], [a.x2 - L * Math.cos(ang + k), a.y2 - L * Math.sin(ang + k)]]; }
    const refreshAll = () => S.pages.forEach(drawOverlay);
    function select(a) { S.sel = a; if (a) { for (const k of ['color', 'size', 'font', 'bold', 'italic', 'width']) if (a[k] !== undefined) S.props[k] = a[k]; syncProps(); } refreshAll(); }
    function syncProps() { colorIn.value = /^#[0-9a-f]{6}$/i.test(S.props.color) ? S.props.color : '#000000'; sizeIn.value = S.props.size; fontSel.value = S.props.font; widthIn.value = S.props.width; boldB.classList.toggle('on', !!S.props.bold); italB.classList.toggle('on', !!S.props.italic); }
    function setProp(k, v) {
      S.props[k] = v; const a = S.sel; if (!a) return;
      if (k === 'fill') { if (['rect', 'ellipse', 'whiteout'].includes(a.type)) a.fill = v; }
      else if (['size', 'font', 'bold', 'italic'].includes(k)) { if (a.type === 'text') a[k] = v; }
      else if (k === 'width') { if (!['text', 'image', 'whiteout', 'redact', 'highlight'].includes(a.type)) a.width = v; }
      else if (k === 'color') { if (a.type !== 'image' && a.type !== 'whiteout' && a.type !== 'redact') a.color = v; }
      clearTimeout(setProp._t); setProp._t = setTimeout(push, 400); const e = pageOf(a); e && drawOverlay(e);
    }
    function delSel() { const a = S.sel; if (!a) return; const e = pageOf(a); e.anns.splice(e.anns.indexOf(a), 1); S.sel = null; S.editing = null; push(); drawOverlay(e); }
    document.addEventListener('keydown', onKey); function onKey(ev) {
      if (!document.body.contains(root)) { document.removeEventListener('keydown', onKey); return; }
      if (S.editing) { if (ev.key === 'Escape') { S.editing = null; refreshAll(); } return; }
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && S.sel) { ev.preventDefault(); delSel(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); }
      else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'y') { ev.preventDefault(); redo(); }
      else if (ev.key === 'Escape') { S.sel = null; refreshAll(); }
    }
    const pos = (ev, e) => { const r = e.ov.getBoundingClientRect(); return [(ev.clientX - r.left) / S.z, (ev.clientY - r.top) / S.z]; };
    function annDown(ev, e, a) {
      if (S.tool !== 'select') return; if (S.editing === a) return; ev.stopPropagation(); ev.preventDefault(); const wasSel = S.sel === a; S.editing = null; select(a);
      const start = pos(ev, e), orig = JSON.parse(JSON.stringify(a)); let moved = false;
      const mv = m => { const p = pos(m, e), dx = p[0] - start[0], dy = p[1] - start[1]; if (!moved && Math.hypot(dx, dy) * S.z < 3) return; moved = true; if (a.pts) a.pts = orig.pts.map(q => [q[0] + dx, q[1] + dy]); else if (a.type === 'line' || a.type === 'arrow') { a.x1 = orig.x1 + dx; a.y1 = orig.y1 + dy; a.x2 = orig.x2 + dx; a.y2 = orig.y2 + dy; } else { a.x = orig.x + dx; a.y = orig.y + dy; } drawOverlay(e); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); if (moved) push(); else if (wasSel && a.type === 'text') { S.editing = a; drawOverlay(e); } };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    }
    function startResize(ev, e, a) {
      ev.stopPropagation(); ev.preventDefault(); const start = pos(ev, e), ow = a.w, oh = a.h, ratio = a.type === 'image' ? ow / oh : 0;
      const mv = m => { const p = pos(m, e); a.w = Math.max(6, ow + p[0] - start[0]); a.h = ratio ? a.w / ratio : Math.max(6, oh + p[1] - start[1]); drawOverlay(e); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); push(); }; addEventListener('pointermove', mv); addEventListener('pointerup', up);
    }
    function wireOverlay(e) {
      const ov = e.ov;
      ov.onpointerdown = ev => {
        if (S.tool === 'select' && ev.target.closest && ev.target.closest('.ann')) return; const t = S.tool, p = pos(ev, e); const P = S.props;
        if (t === 'select') { if (S.editing) { S.editing = null; } S.sel = null; refreshAll(); return; }
        if (t === 'text') { ev.preventDefault(); const a = { id: S.uid++, type: 'text', x: p[0], y: p[1], text: 'Text', size: P.size, color: P.color, font: P.font, bold: P.bold, italic: P.italic }; e.anns.push(a); S.sel = a; S.editing = a; setTool('select'); S.sel = a; S.editing = a; drawOverlay(e); return; }
        if (t === 'edit') { ev.preventDefault(); editExisting(e, p); return; }
        ev.preventDefault(); ov.setPointerCapture(ev.pointerId); let a;
        if (t === 'pen') a = { id: S.uid++, type: 'pen', pts: [p], color: P.color, width: P.width };
        else if (LINES.includes(t)) a = { id: S.uid++, type: t, x1: p[0], y1: p[1], x2: p[0], y2: p[1], color: P.color, width: P.width };
        else a = { id: S.uid++, type: t, x: p[0], y: p[1], w: 0, h: 0, color: t === 'highlight' ? '#ffe600' : P.color, width: P.width, fill: t === 'whiteout' ? '#ffffff' : (t === 'rect' || t === 'ellipse') ? P.fill : '' };
        if (t === 'whiteout') a.fill = sampleBg(e, p[0], p[1]); e.anns.push(a);
        const mv = m => { const q = pos(m, e); if (a.type === 'pen') a.pts.push(q); else if (LINES.includes(a.type)) { a.x2 = q[0]; a.y2 = q[1]; } else { a.w = q[0] - p[0]; a.h = q[1] - p[1]; } drawOverlay(e); };
        const up = () => {
          ov.removeEventListener('pointermove', mv); ov.removeEventListener('pointerup', up);
          if (RECTS.includes(a.type)) { if (a.w < 0) { a.x += a.w; a.w = -a.w; } if (a.h < 0) { a.y += a.h; a.h = -a.h; } }
          const tiny = a.type === 'pen' ? a.pts.length < 2 : LINES.includes(a.type) ? Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 3 : (a.w < 3 || a.h < 3);
          if (tiny) e.anns.splice(e.anns.indexOf(a), 1); else push(); drawOverlay(e);
        };
        ov.addEventListener('pointermove', mv); ov.addEventListener('pointerup', up);
      };
      ov.onpointermove = async ev => {
        if (S.tool !== 'edit') return; const hl = ov.querySelector('.hl') || ov.appendChild(el('div', { className: 'hl' })); const ls = await getLines(e); if (!ls) return; const p = pos(ev, e), ln = ls.find(l => p[0] >= l.x - 2 && p[0] <= l.x + l.w + 2 && p[1] >= l.top && p[1] <= l.top + l.hgt);
        if (!ln) { hl.style.display = 'none'; return; } Object.assign(hl.style, { display: 'block', left: ln.x * S.z + 'px', top: ln.top * S.z + 'px', width: ln.w * S.z + 'px', height: ln.hgt * S.z + 'px' });
      };
    }
    function sampleBg(e, x, y) {
      try { const cv = e.pg._cv, k = cv.width / (e.w); const d = cv.getContext('2d').getImageData(Math.max(0, Math.round((x - 3) * k)), Math.max(0, Math.round((y - 3) * k)), 1, 1).data; if (d[3]) return '#' + [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join(''); } catch { } return '#ffffff';
    }
    function lightestAround(e, l) {
      const pts = [[l.x - 6, l.top + l.hgt / 2], [l.x + l.w + 6, l.top + l.hgt / 2], [l.x - 6, l.top - 3], [l.x + l.w + 6, l.top + l.hgt + 3]]; let best = null, bl = -1;
      for (const [x, y] of pts) { const c = sampleBg(e, x + 3, y + 3), v = parseInt(c.slice(1, 3), 16) + parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5, 7), 16); if (v > bl) { bl = v; best = c; } } return best || '#ffffff';
    }
    function inkColor(e, l) {
      try { const cv = e.pg._cv, k = cv.width / e.w, id = cv.getContext('2d').getImageData(Math.round(l.x * k), Math.round(l.top * k), Math.max(1, Math.round(l.w * k)), Math.max(1, Math.round(l.hgt * k))).data; let best = 765, c = [0, 0, 0]; for (let i = 0; i < id.length; i += 4) { const s = id[i] + id[i + 1] + id[i + 2]; if (s < best) { best = s; c = [id[i], id[i + 1], id[i + 2]]; } } return '#' + c.map(v => v.toString(16).padStart(2, '0')).join(''); } catch { return '#000000'; }
    }

    /* ---------- edit existing text ---------- */
    async function getLines(e) {
      if (e.blank) return null; const p = await ppage(e.src), rot = totalRot(e, p), key = e.src + ':' + rot; if (S.lines[key]) return S.lines[key];
      const vp = p.getViewport({ scale: 1, rotation: rot }), tc = await p.getTextContent(), items = [];
      for (const it of tc.items) { if (!it.str || !it.str.trim()) continue; const t = pdfjsLib.Util.transform(vp.transform, it.transform); if (Math.abs(t[1]) > 0.05 || Math.abs(t[2]) > 0.05 * Math.abs(t[3]) + 0.05) continue; const size = Math.hypot(t[2], t[3]), st = tc.styles[it.fontName] || {}; items.push({ str: it.str, x: t[4], base: t[5], w: it.width, size, fam: st.fontFamily || '', fname: it.fontName || '' }); }
      items.sort((a, b) => a.base - b.base || a.x - b.x); const lines = [];
      for (const it of items) { const ln = lines.find(l => Math.abs(l.base - it.base) < it.size * 0.3 && it.x >= l.x + l.w - it.size * 0.3 && it.x - (l.x + l.w) < it.size * 1.5); if (ln) { const gap = it.x - (ln.x + ln.w); ln.str += (gap > it.size * 0.15 && !ln.str.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '') + it.str; ln.w = it.x + it.w - ln.x; ln.size = Math.max(ln.size, it.size); } else lines.push({ str: it.str, x: it.x, base: it.base, w: it.w, size: it.size, fam: it.fam, fname: it.fname }); }
      lines.forEach(l => { l.top = l.base - l.size * 0.88; l.hgt = l.size * 1.12; }); return (S.lines[key] = lines.filter(l => l.str.trim()));
    }
    async function editExisting(e, p) {
      const ls = await getLines(e); if (!ls) { status.textContent = 'This is a blank page: use the Text tool.'; return; } const l = ls.find(l => p[0] >= l.x - 2 && p[0] <= l.x + l.w + 2 && p[1] >= l.top && p[1] <= l.top + l.hgt);
      if (!l) { status.textContent = 'No editable text there (it may be an image or scanned page; try the Text tool with White-out).'; return; }
      const fam = /mono|courier/i.test(l.fam + l.fname) ? 'Courier' : /serif(?!.*sans)|times|georgia|garamond/i.test(l.fam + l.fname) && !/sans/i.test(l.fam + l.fname) ? 'Times' : 'Helvetica';
      const wo = { id: S.uid++, type: 'whiteout', x: l.x - 1.5, y: l.top - 1, w: l.w + 3, h: l.hgt + 2, color: '#fff', fill: lightestAround(e, l) };
      const tx = { id: S.uid++, type: 'text', x: l.x, y: l.base - l.size * BASE, text: l.str, size: Math.round(l.size * 10) / 10, color: inkColor(e, l), font: fam, bold: /bold|black|heavy/i.test(l.fname + l.fam), italic: /italic|oblique/i.test(l.fname + l.fam) };
      e.anns.push(wo, tx); S.sel = tx; S.editing = tx; S.tool = 'select'; Object.entries(toolBtns).forEach(([k, b]) => b.classList.toggle('on', k === 'select')); view.dataset.tool = 'select'; syncProps(); refreshAll();
      status.textContent = 'Editing text. Click outside to finish. (The original is covered; use "Flatten" on save to remove it completely.)';
    }

    /* ---------- images & signature ---------- */
    imgIn.onchange = async () => { const f0 = imgIn.files[0]; if (!f0 || !S.pages.length) return; try { const f = await snapshot(f0); const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f); }); await placeImage(await normalizeImg(url, f.name)); } catch (e) { status.textContent = e.message; } imgIn.value = ''; };
    async function normalizeImg(url, name) { if (/^data:image\/(png|jpeg)/.test(url)) return url; const im = await loadImage(await (await fetch(url)).blob()); const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); return c.toDataURL('image/png'); }
    function currentPage() { const r = view.getBoundingClientRect(); let best = S.pages[0], bd = 1e9; for (const e of S.pages) { if (!e.pg) continue; const q = e.pg.getBoundingClientRect(), d = Math.abs(q.top + q.height / 2 - (r.top + r.height / 2)); if (d < bd) { bd = d; best = e; } } return best; }
    async function placeImage(url) {
      const im = new Image(); im.src = url; await im.decode(); const e = currentPage(), w = Math.min(e.w * 0.4, im.naturalWidth), h = w * im.naturalHeight / im.naturalWidth, id = 'i' + S.iuid++; S.imgs[id] = url;
      const a = { id: S.uid++, type: 'image', img: id, x: (e.w - w) / 2, y: (e.h - h) / 2, w, h }; e.anns.push(a); push(); setTool('select'); select(a); e.pg.scrollIntoView({ block: 'center' });
    }
    function signDialog() {
      if (!S.pages.length) return; const c = el('canvas', { width: 700, height: 240, className: 'sigc' }), x = c.getContext('2d'); x.lineWidth = 5; x.lineCap = 'round'; x.strokeStyle = '#111'; let dr = false, dirty = false;
      const pt = ev => { const r = c.getBoundingClientRect(); return [(ev.clientX - r.left) * c.width / r.width, (ev.clientY - r.top) * c.height / r.height]; };
      c.onpointerdown = ev => { dr = true; c.setPointerCapture(ev.pointerId); x.beginPath(); x.moveTo(...pt(ev)); }; c.onpointermove = ev => { if (dr) { x.lineTo(...pt(ev)); x.stroke(); dirty = true; } }; c.onpointerup = () => dr = false;
      const dlg = el('div', { className: 'sigdlg' }, el('div', { className: 'sigbox' }, el('b', { textContent: 'Draw your signature' }), c, el('div', { className: 'row' }, btn('Clear', '', () => { x.clearRect(0, 0, 700, 240); dirty = false; }), btn('Cancel', '', () => dlg.remove()), btn('Use signature', '', async () => { if (!dirty) return; const d = x.getImageData(0, 0, 700, 240).data; let x0 = 700, y0 = 240, x1 = 0, y1 = 0; for (let yy = 0; yy < 240; yy++) for (let xx = 0; xx < 700; xx++) if (d[(yy * 700 + xx) * 4 + 3] > 20) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; } const t = document.createElement('canvas'); t.width = x1 - x0 + 8; t.height = y1 - y0 + 8; t.getContext('2d').drawImage(c, x0 - 4, y0 - 4, t.width, t.height, 0, 0, t.width, t.height); dlg.remove(); await placeImage(t.toDataURL('image/png')); }, 'primary'))));
      root.append(dlg);
    }

    /* ---------- export ---------- */
    async function exportPdf(flatten) {
      const src = await PDFDocument.load(S.bytes, { ignoreEncryption: true }), out = await PDFDocument.create(), fc = {};
      const font = async (fam, b, i) => { const k = fam + b + i; return fc[k] || (fc[k] = await out.embedFont(StandardFonts[FONTS[fam].std[(b ? 1 : 0) + (i ? 2 : 0)]])); };
      const safe = (t, f) => [...t].map(ch => { try { f.encodeText(ch); return ch; } catch { exportPdf.lossy = true; return '?'; } }).join('');
      exportPdf.lossy = false;
      for (const e of S.pages) {
        let page, conv, rot = 0, burned = false;
        const burn = e.anns.some(a => a.type === 'redact') || (flatten && e.anns.some(a => a.type === 'whiteout'));
        if (e.blank) { page = out.addPage([e.w, e.h]); conv = (x, y) => [x, e.h - y]; }
        else {
          const p = await ppage(e.src), R = totalRot(e, p), vp = p.getViewport({ scale: 1, rotation: R });
          if (burn) {
            const sc = 2.2, c = document.createElement('canvas'); c.width = Math.round(vp.width * sc); c.height = Math.round(vp.height * sc); const x = c.getContext('2d'); await p.render({ canvasContext: x, viewport: p.getViewport({ scale: sc, rotation: R }) }).promise;
            for (const a of e.anns) if (a.type === 'redact' || a.type === 'whiteout') { x.fillStyle = a.type === 'redact' ? '#000' : (a.fill || '#fff'); x.fillRect(a.x * sc, a.y * sc, a.w * sc, a.h * sc); }
            const jpg = await out.embedJpg(new Uint8Array(await (await canvasBlob(c, 'image/jpeg', 0.92)).arrayBuffer())); page = out.addPage([vp.width, vp.height]); page.drawImage(jpg, { x: 0, y: 0, width: vp.width, height: vp.height }); conv = (x2, y2) => [x2, vp.height - y2]; burned = true;
          } else { const [cp] = await out.copyPages(src, [e.src]); page = out.addPage(cp); page.setRotation(degrees(R)); conv = (x2, y2) => vp.convertToPdfPoint(x2, y2); rot = R; }
        }
        for (const a of e.anns) {
          const col = c => hexRgb(c || '#000000');
          if (a.type === 'text') { const f = await font(a.font, a.bold, a.italic); a.text.split('\n').forEach((ln, i) => { const t = safe(ln, f); if (!t) return; const q = conv(a.x, a.y + a.size * BASE + i * a.size * LH); page.drawText(t, { x: q[0], y: q[1], size: a.size, font: f, color: col(a.color), rotate: degrees(rot) }); }); }
          else if (RECTS.includes(a.type)) {
            if (burned && (a.type === 'redact' || a.type === 'whiteout')) continue;
            const p1 = conv(a.x, a.y), p2 = conv(a.x + a.w, a.y + a.h), x0 = Math.min(p1[0], p2[0]), y0 = Math.min(p1[1], p2[1]), w = Math.abs(p1[0] - p2[0]), hh = Math.abs(p1[1] - p2[1]);
            if (a.type === 'ellipse') { const sw = rot % 180 ? hh : w, sh = rot % 180 ? w : hh; page.drawEllipse({ x: x0 + w / 2, y: y0 + hh / 2, xScale: sw / 2, yScale: sh / 2, borderColor: col(a.color), borderWidth: a.width, ...(a.fill ? { color: col(a.fill) } : {}) }); }
            else if (a.type === 'highlight') page.drawRectangle({ x: x0, y: y0, width: w, height: hh, color: col(a.color), opacity: 0.4 });
            else if (a.type === 'whiteout') page.drawRectangle({ x: x0, y: y0, width: w, height: hh, color: col(a.fill || '#ffffff') });
            else if (a.type === 'redact') page.drawRectangle({ x: x0, y: y0, width: w, height: hh, color: rgb(0, 0, 0) });
            else page.drawRectangle({ x: x0, y: y0, width: w, height: hh, borderColor: col(a.color), borderWidth: a.width, ...(a.fill ? { color: col(a.fill) } : {}) });
          } else if (a.type === 'image') {
            const url = S.imgs[a.img], bytes = Uint8Array.from(atob(url.split(',')[1]), ch => ch.charCodeAt(0)), im = url.startsWith('data:image/png') ? await out.embedPng(bytes) : await out.embedJpg(bytes), q = conv(a.x, a.y + a.h);
            page.drawImage(im, { x: q[0], y: q[1], width: a.w, height: a.h, rotate: degrees(rot) });
          } else {
            const seg = (x1, y1, x2, y2) => { const s = conv(x1, y1), t = conv(x2, y2); page.drawLine({ start: { x: s[0], y: s[1] }, end: { x: t[0], y: t[1] }, thickness: a.width, color: col(a.color), lineCap: LineCapStyle.Round }); };
            if (a.type === 'pen') for (let i = 1; i < a.pts.length; i++) seg(a.pts[i - 1][0], a.pts[i - 1][1], a.pts[i][0], a.pts[i][1]);
            else { seg(a.x1, a.y1, a.x2, a.y2); if (a.type === 'arrow') { const [p, q] = arrowHead(a); seg(p[0], p[1], a.x2, a.y2); seg(q[0], q[1], a.x2, a.y2); } }
          }
        }
      }
      return out.save();
    }
    async function save() {
      if (!S.pages.length) { status.textContent = 'Open a PDF first.'; return; }
      const needsFlat = S.pages.some(e => e.anns.some(a => a.type === 'whiteout')), flat = needsFlat && confirm('You covered some content with white-out/edited text.\n\nOK = remove the original text completely (pages with edits are converted to images + your text).\nCancel = keep pages as vector PDF (the covered original text stays hidden in the file).');
      saveBtn.disabled = true; status.textContent = 'Saving…'; try { const bytes = await exportPdf(flat); await api.saveFile(blobOf(bytes, PDF), S.nameBase + '-edited.pdf'); status.textContent = 'Saved ' + S.nameBase + '-edited.pdf' + (exportPdf.lossy ? '. Note: some characters are not supported by the built-in fonts and became "?".' : '.'); } catch (er) { console.error(er); status.textContent = 'Save failed: ' + er.message; }
      saveBtn.disabled = false;
    }
    S.api = { loadBytes, exportPdf, setTool, getLines, editExisting, S, select, push, drawOverlay, prepare, renderAll };
    mount.last = S.api;
    // drop a file anywhere
    view.ondragover = ev => ev.preventDefault(); view.ondrop = async ev => { ev.preventDefault(); const f = ev.dataTransfer.files[0]; if (f && /\.pdf$/i.test(f.name)) { S.nameBase = base(f.name); await loadBytes(await (await snapshot(f)).arrayBuffer()); } };
    view.append(el('div', { className: 'empty' }, el('p', { textContent: 'Open a PDF to edit it like a document: click text to change it, add text, draw, highlight, sign, white-out or redact, and manage pages.' }), btn('📂 Open a PDF', '', () => fileIn.click(), 'primary'), btn('🆕 Blank document', '', () => newBlank())));
    window.__pdfed = S.api;
  }
  return { mount, get api() { return mount.last; } };
})();

TOOLS.unshift({ id: 'pdfeditor', group: 'pdf', icon: '✏️', title: 'PDF editor (visual)', desc: 'Edit a PDF like a document: change text, add text, draw, highlight, sign, white-out, redact, insert images, manage pages.', custom: PDFED.mount, full: true });
