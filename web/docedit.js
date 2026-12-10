/* DocForge document editor: a Word-style editor. Open DOCX/TXT/HTML/MD, format, insert tables/images, save as DOCX / PDF / HTML / TXT. */
const DOCED = (() => {
  const FONT_LIST = ['Arial', 'Calibri', 'Cambria', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New', 'Trebuchet MS'];
  const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
  const rgbHex = c => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c || ''); return m ? [m[1], m[2], m[3]].map(v => (+v).toString(16).padStart(2, '0')).join('') : undefined; };

  function sanitize(html) {
    const d = new DOMParser().parseFromString(html, 'text/html');
    d.querySelectorAll('script,iframe,object,embed,link,meta,style,form').forEach(n => n.remove());
    d.querySelectorAll('*').forEach(n => [...n.attributes].forEach(a => { if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name); }));
    return d.body.innerHTML;
  }
  function mdToHtml(md) {
    const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;'), inl = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<i>$1</i>').replace(/`(.+?)`/g, '<code>$1</code>');
    let out = '', list = '';
    for (const l of md.split(/\r?\n/)) {
      let m; const close = () => { if (list) { out += `</${list}>`; list = ''; } };
      if ((m = l.match(/^(#{1,6})\s+(.*)/))) { close(); out += `<h${m[1].length}>${inl(m[2])}</h${m[1].length}>`; }
      else if ((m = l.match(/^\s*[-*+]\s+(.*)/))) { if (list !== 'ul') { close(); out += '<ul>'; list = 'ul'; } out += `<li>${inl(m[1])}</li>`; }
      else if ((m = l.match(/^\s*\d+\.\s+(.*)/))) { if (list !== 'ol') { close(); out += '<ol>'; list = 'ol'; } out += `<li>${inl(m[1])}</li>`; }
      else { close(); out += l.trim() ? `<p>${inl(l)}</p>` : ''; }
    }
    return out + (list ? `</${list}>` : '');
  }

  /* ----- DOM -> DOCX ----- */
  function toDocx(root) {
    const D = docx, AL = { left: D.AlignmentType.LEFT, center: D.AlignmentType.CENTER, right: D.AlignmentType.RIGHT, justify: D.AlignmentType.JUSTIFIED };
    const HL = [D.HeadingLevel.HEADING_1, D.HeadingLevel.HEADING_2, D.HeadingLevel.HEADING_3, D.HeadingLevel.HEADING_4, D.HeadingLevel.HEADING_5, D.HeadingLevel.HEADING_6];
    function runs(node, st = {}) {
      const out = [];
      for (const n of node.childNodes) {
        if (n.nodeType === 3) { if (n.textContent) out.push(new D.TextRun({ text: n.textContent, bold: st.b, italics: st.i, underline: st.u ? {} : undefined, strike: st.s, color: st.c, size: st.sz, font: st.f, shading: st.bg ? { type: D.ShadingType.CLEAR, fill: st.bg, color: 'auto' } : undefined })); continue; }
        if (n.nodeType !== 1) continue; const tag = n.tagName, s = { ...st };
        if (tag === 'BR') { out.push(new D.TextRun({ break: 1 })); continue; }
        if (tag === 'IMG') { try { const m = /^data:image\/(png|jpe?g|gif);base64,(.*)$/.exec(n.src); if (m) { const w = Math.min(n.naturalWidth || n.width || 300, 520), r = (n.naturalHeight || n.height || 200) / (n.naturalWidth || n.width || 300); out.push(new D.ImageRun({ type: m[1] === 'jpeg' ? 'jpg' : m[1], data: Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)), transformation: { width: Math.round(w), height: Math.round(w * r) } })); } } catch (e) { console.warn(e); } continue; }
        if (tag === 'B' || tag === 'STRONG') s.b = true; if (tag === 'I' || tag === 'EM') s.i = true; if (tag === 'U') s.u = true; if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') s.s = true; if (tag === 'FONT' && n.getAttribute('color')) s.c = n.getAttribute('color').replace('#', '');
        const cs = n.style; if (cs) { if (cs.fontWeight === 'bold' || +cs.fontWeight >= 600) s.b = true; if (cs.fontStyle === 'italic') s.i = true; const td = cs.textDecoration + ' ' + cs.textDecorationLine; if (/underline/.test(td)) s.u = true; if (/line-through/.test(td)) s.s = true; if (cs.color) s.c = rgbHex(cs.color) || s.c; if (cs.backgroundColor) s.bg = rgbHex(cs.backgroundColor) || s.bg; if (cs.fontSize) { const px = parseFloat(cs.fontSize); if (px) s.sz = Math.round(px * 0.75 * 2); } if (cs.fontFamily) s.f = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim(); }
        if (tag === 'A' && n.href) out.push(new D.ExternalHyperlink({ link: n.href, children: runs(n, { ...s, c: '0563C1', u: true }) })); else out.push(...runs(n, s));
      }
      return out;
    }
    const align = n => AL[(n.style && n.style.textAlign) || n.getAttribute('align')] || undefined;
    function blocks(node) {
      const out = []; let loose = [];
      const flush = () => { if (loose.some(x => (x.textContent || '').trim() || x.nodeName === 'IMG')) { const f = document.createElement('div'); loose.forEach(x => f.append(x.cloneNode(true))); out.push(new D.Paragraph({ children: runs(f) })); } loose = []; };
      for (const n of node.childNodes) {
        const tag = n.nodeType === 1 ? n.tagName : '';
        if (/^(P|H[1-6]|UL|OL|TABLE|DIV|BLOCKQUOTE|PRE|HR)$/.test(tag)) {
          flush();
          if (/^H[1-6]$/.test(tag)) out.push(new D.Paragraph({ heading: HL[+tag[1] - 1], alignment: align(n), children: runs(n) }));
          else if (tag === 'UL') [...n.children].forEach(li => out.push(new D.Paragraph({ bullet: { level: 0 }, children: runs(li) })));
          else if (tag === 'OL') [...n.children].forEach((li, i) => out.push(new D.Paragraph({ indent: { left: 720, hanging: 360 }, children: [new D.TextRun(`${i + 1}. `), ...runs(li)] })));
          else if (tag === 'TABLE') { const rows = [...n.querySelectorAll('tr')].map(tr => new D.TableRow({ children: [...tr.children].map(td => { const b = blocks(td); return new D.TableCell({ children: b.length ? b : [new D.Paragraph('')] }); }) })); if (rows.length) out.push(new D.Table({ width: { size: 100, type: D.WidthType.PERCENTAGE }, rows })); }
          else if (tag === 'DIV' && [...n.children].some(c => /^(P|H[1-6]|UL|OL|TABLE|DIV)$/.test(c.tagName))) out.push(...blocks(n));
          else if (tag === 'HR') out.push(new D.Paragraph({ border: { bottom: { style: D.BorderStyle.SINGLE, size: 6, color: '999999' } } }));
          else out.push(new D.Paragraph({ alignment: align(n), children: runs(n) }));
        } else loose.push(n);
      }
      flush(); return out;
    }
    const kids = blocks(root);
    return new D.Document({ sections: [{ children: kids.length ? kids : [new D.Paragraph('')] }] });
  }

  function mount(panel, api) {
    panel.parentElement.classList.add('full');
    const bar = h('div', { className: 'tb1 dtb' }), bar2 = h('div', { className: 'tb2 dtb' }), wrap = h('div', { className: 'dwrap' }), page = h('div', { className: 'docpage', contentEditable: 'true', spellcheck: true }), status = h('div', { className: 'pstat', textContent: 'Type here, or open a Word / text file. Everything stays on your device.' });
    const fileIn = h('input', { type: 'file', accept: '.docx,.txt,.md,.markdown,.html,.htm', hidden: true }), imgIn = h('input', { type: 'file', accept: 'image/*', hidden: true });
    let name = 'document';
    const ex = (cmd, val) => { page.focus(); document.execCommand('styleWithCSS', false, true); document.execCommand(cmd, false, val); };
    const b = (label, tip, fn, cls = '') => h('button', { className: 'pb ' + cls, textContent: label, title: tip, onmousedown: e => e.preventDefault(), onclick: fn });
    const sel = (opts, tip, fn, w) => { const s = h('select', { title: tip, onchange: () => { fn(s.value); s.selectedIndex = 0; } }); s.append(h('option', { value: '', textContent: tip })); opts.forEach(([v, t]) => s.append(h('option', { value: v, textContent: t }))); if (w) s.style.width = w; return s; };
    const setSize = px => { page.focus(); document.execCommand('styleWithCSS', false, false); document.execCommand('fontSize', false, '7'); page.querySelectorAll('font[size="7"]').forEach(f => { f.removeAttribute('size'); f.style.fontSize = px + 'px'; }); };
    const colorIn = h('input', { type: 'color', value: '#000000', title: 'Text colour', oninput: () => ex('foreColor', colorIn.value) }), hiIn = h('input', { type: 'color', value: '#ffff00', title: 'Highlight colour', oninput: () => ex('hiliteColor', hiIn.value) });
    bar.append(b('📂 Open', 'Open .docx / .txt / .md / .html', () => fileIn.click()), b('🆕', 'New document', () => { page.innerHTML = '<p><br></p>'; name = 'document'; page.focus(); }), b('↶', 'Undo', () => ex('undo')), b('↷', 'Redo', () => ex('redo')),
      sel([['H1', 'Heading 1'], ['H2', 'Heading 2'], ['H3', 'Heading 3'], ['P', 'Normal text']], 'Style', v => ex('formatBlock', v), '90px'),
      sel(FONT_LIST.map(f => [f, f]), 'Font', v => ex('fontName', v), '90px'), sel(SIZES.map(s => [Math.round(s * 4 / 3), s + ' pt']), 'Size', v => setSize(+v), '70px'),
      b('B', 'Bold (Ctrl+B)', () => ex('bold')), b('I', 'Italic (Ctrl+I)', () => ex('italic')), b('U', 'Underline (Ctrl+U)', () => ex('underline')), b('S̶', 'Strikethrough', () => ex('strikeThrough')), colorIn, hiIn);
    const saveSel = sel([['docx', 'Word (.docx)'], ['pdf', 'PDF (basic layout)'], ['print', 'PDF via Print (keeps look)'], ['html', 'Web page (.html)'], ['txt', 'Plain text (.txt)']], '💾 Save as…', v => save(v), '120px'); saveSel.className = 'primary-sel';
    bar2.append(b('⯇', 'Align left', () => ex('justifyLeft'), 'sm'), b('≡', 'Centre', () => ex('justifyCenter'), 'sm'), b('⯈', 'Align right', () => ex('justifyRight'), 'sm'), b('☰', 'Justify', () => ex('justifyFull'), 'sm'),
      b('• List', 'Bullet list', () => ex('insertUnorderedList'), 'sm'), b('1. List', 'Numbered list', () => ex('insertOrderedList'), 'sm'), b('⇥', 'Indent', () => ex('indent'), 'sm'), b('⇤', 'Outdent', () => ex('outdent'), 'sm'),
      b('▦ Table', 'Insert table', () => { const r = +prompt('Rows?', '3'), c = +prompt('Columns?', '3'); if (r > 0 && c > 0 && r < 100 && c < 20) ex('insertHTML', '<table style="border-collapse:collapse;width:100%">' + ('<tr>' + '<td style="border:1px solid #999;padding:6px">&nbsp;</td>'.repeat(c) + '</tr>').repeat(r) + '</table><p><br></p>'); }, 'sm'),
      b('🖼 Image', 'Insert image', () => imgIn.click(), 'sm'), b('🔗 Link', 'Insert link', () => { const u = prompt('Link address (https://…)'); if (u) ex('createLink', u); }, 'sm'), b('― Line', 'Horizontal line', () => ex('insertHorizontalRule'), 'sm'), b('✕ Clear format', 'Remove formatting', () => ex('removeFormat'), 'sm'), saveSel);
    wrap.append(page); panel.append(h('div', { className: 'ped' }, bar, bar2, wrap, status, fileIn, imgIn));
    page.innerHTML = '<p><br></p>';

    fileIn.onchange = async () => {
      const f0 = fileIn.files[0]; if (!f0) return; name = base(f0.name); status.textContent = 'Opening…';
      try {
        const f = await snapshot(f0); const e = ext(f.name);
        if (e === 'docx') page.innerHTML = sanitize((await mammoth.convertToHtml({ arrayBuffer: await buf(f) })).value);
        else if (e === 'html' || e === 'htm') page.innerHTML = sanitize(await f.text());
        else if (e === 'md' || e === 'markdown') page.innerHTML = mdToHtml(await f.text());
        else page.innerHTML = (await f.text()).split(/\r?\n/).map(l => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;') || '<br>'}</p>`).join('');
        status.textContent = `Opened ${f.name}. Word files keep text, headings, lists, tables and images; page layout and complex styles are simplified.`;
      } catch (er) { status.textContent = 'Could not open that file: ' + er.message; }
      fileIn.value = '';
    };
    imgIn.onchange = async () => { const f0 = imgIn.files[0]; if (!f0) return; try { const f = await snapshot(f0); const fr = new FileReader(); fr.onload = () => ex('insertImage', fr.result); fr.readAsDataURL(f); } catch (er) { status.textContent = er.message; } imgIn.value = ''; };

    async function save(kind) {
      if (!kind) return; status.textContent = 'Saving…';
      try {
        if (kind === 'print') { document.body.classList.add('pdoc'); status.textContent = 'In the print dialog choose "Save as PDF".'; setTimeout(() => { window.print(); document.body.classList.remove('pdoc'); }, 50); return; }
        if (kind === 'docx') await api.saveFile(await docx.Packer.toBlob(toDocx(page)), name + '.docx');
        else if (kind === 'pdf') await api.saveFile(blobOf(await textToPdf(htmlToBlocks(page.innerHTML)), PDF), name + '.pdf');
        else if (kind === 'html') await api.saveFile(new Blob([`<!doctype html><meta charset="utf-8"><title>${name}</title><body>${page.innerHTML}`], { type: 'text/html' }), name + '.html');
        else await api.saveFile(new Blob([page.innerText], { type: 'text/plain' }), name + '.txt');
        status.textContent = 'Saved ' + name + '.' + (kind === 'pdf' ? 'pdf (basic layout: text, headings, lists, tables; use "PDF via Print" to keep the exact look)' : kind);
      } catch (er) { console.error(er); status.textContent = 'Save failed: ' + er.message; }
    }
    mount.last = { page, save, toDocx, sanitize };
  }
  return { mount, toDocx, get api() { return mount.last; } };
})();

TOOLS.unshift({ id: 'docedit', group: 'convert', icon: '📝', title: 'Document editor (Word-style)', desc: 'Write and edit documents like Word: fonts, lists, tables, images. Opens DOCX; saves DOCX, PDF, HTML, TXT.', custom: DOCED.mount, full: true });
