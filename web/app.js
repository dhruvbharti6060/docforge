/* DocForge UI */
const $ = (s, r = document) => r.querySelector(s);
let group = 'all', query = '';
const h = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const GROUPS = [['all', 'All'], ['scan', 'Scan'], ['convert', 'Convert'], ['pdf', 'PDF tools'], ['media', 'Video & Audio'], ['image', 'Images'], ['util', 'Utilities']];
(() => { const nav = $('#tabs'); nav.innerHTML = ''; GROUPS.forEach(([g, label]) => nav.append(h('button', { textContent: label, className: g === 'all' ? 'on' : '' , onclick: e => { group = g; nav.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === e.target)); renderGrid(); } }))); })();

function renderGrid() {
  const g = $('#grid'); g.innerHTML = '';
  TOOLS.filter(t => (!t.nativeOnly || (typeof nativeVideo === 'function' && nativeVideo())) && (group === 'all' || t.group === group) && (t.title + ' ' + t.desc).toLowerCase().includes(query)).forEach(t => {
    const b = document.createElement('button'); b.className = 'card';
    b.innerHTML = `<div class="ic">${t.icon}</div><h3></h3><p></p>`;
    $('h3', b).textContent = t.title; $('p', b).textContent = t.desc;
    b.onclick = () => openTool(t); g.append(b);
  });
  if (!g.children.length) g.innerHTML = '<p class="note">No tool matches your search.</p>';
}
$('#q').oninput = e => { query = e.target.value.toLowerCase(); renderGrid(); };

async function saveFile(blob, name) {
  const C = window.Capacitor;
  if (C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.Filesystem) {
    const data = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(',')[1]); fr.readAsDataURL(blob); });
    const { uri } = await C.Plugins.Filesystem.writeFile({ path: name, data, directory: 'CACHE' });
    await C.Plugins.Share.share({ title: name, url: uri, dialogTitle: 'Save or share ' + name });
    return;
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function openTool(t) {
  let files = [];
  const panel = $('#panel'); panel.innerHTML = '';
  $('.sheet').classList.remove('full');
  if (!t.full) panel.append(h('h2', { textContent: t.icon + ' ' + t.title }), h('p', { className: 'd', textContent: t.desc }));
  if (t.custom) { t.custom(panel, { h, saveFile }); $('#modal').hidden = false; return; }
  const input = h('input', { type: 'file', accept: t.accept, multiple: !!t.multiple, hidden: true });
  const drop = h('div', { className: 'drop', textContent: t.multiple ? 'Tap to choose files, or drop them here' : 'Tap to choose a file, or drop it here', tabIndex: 0 });
  const list = h('ul', { className: 'files' });
  const addFiles = fl => { files = t.multiple ? files.concat([...fl]) : [...fl].slice(0, 1); drawList(); };
  const drawList = () => {
    list.innerHTML = '';
    files.forEach((f, i) => {
      const li = h('li'); li.append(h('span', { textContent: (f._folderName ? f._folderName + ' / ' : '') + f.name + ' (' + (f.size > 1 << 30 ? (f.size / 1073741824).toFixed(2) + ' GB' : f.size > 1 << 20 ? (f.size / 1048576).toFixed(1) + ' MB' : (f.size / 1024).toFixed(0) + ' KB') + ')' }));
      if (t.multiple) { const up = h('button', { textContent: '↑', title: 'Move up', onclick: () => { if (i) { [files[i - 1], files[i]] = [files[i], files[i - 1]]; drawList(); } } }); const dn = h('button', { textContent: '↓', title: 'Move down', onclick: () => { if (i < files.length - 1) { [files[i + 1], files[i]] = [files[i], files[i + 1]]; drawList(); } } }); li.append(up, dn); }
      li.append(h('button', { textContent: '✕', title: 'Remove', onclick: () => { files.splice(i, 1); drawList(); } }));
      list.append(li);
    });
  };
  drop.onclick = () => input.click(); drop.onkeydown = e => (e.key === 'Enter' || e.key === ' ') && input.click();
  const pick = async fl => { const list = [...fl]; drop.classList.add('busy'); const old = drop.textContent; drop.textContent = 'Reading file…'; try { addFiles(await snapshotAll(list)); } catch (e) { msg.className = 'msg er'; msg.textContent = e.message; } drop.textContent = old; drop.classList.remove('busy'); };
  input.onchange = async () => { const big = [...input.files].some(f => f.size > BIG_FILE); await pick(input.files); if (!big) input.value = ''; /* big files stay referenced by the input (clearing it breaks them on Android) */ };
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files); };
  const nv = t.nativePick && typeof nativeVideo === 'function' ? nativeVideo() : null;
  const sizeTxt = b => b > 1 << 30 ? (b / 1073741824).toFixed(2) + ' GB' : (b / 1048576).toFixed(0) + ' MB';
  let folderBtn = null;
  if (nv) {  /* Android app: system pickers, so huge videos are never loaded into memory */
    drop.textContent = 'Tap to choose videos (any size)';
    const folders = [];   // several folders can be queued; each is compressed into its own "<Folder>-compressed"
    const fbar = h('div', { className: 'fbar' });
    const total = () => files.reduce((x, f) => x + f.size, 0);
    const note = () => { msg.className = 'msg'; msg.textContent = files.length > 1 ? files.length + ' videos' + (folders.length > 1 ? ' in ' + folders.length + ' folders' : '') + ' selected (' + sizeTxt(total()) + ' in total)' : ''; };
    const rebuild = () => {
      files = folders.flatMap(F => F.items.map(i => ({ name: i.name, size: i.size, _uri: i.uri, _outRel: F.outRel || '', _folderName: F.folder })));
      fbar.innerHTML = '';
      folders.forEach((F, k) => fbar.append(h('span', { className: 'chip', textContent: '📁 ' + F.folder + ' (' + F.items.length + ' · ' + sizeTxt(F.items.reduce((x, y) => x + y.size, 0)) + ') ' }, h('button', { textContent: '✕', title: 'Remove this folder', onclick: () => { folders.splice(k, 1); rebuild(); } }))));
      drawList(); note();
    };
    const fail = e => { if (!/cancel/i.test((e && e.message) || '')) { msg.className = 'msg er'; msg.textContent = 'Could not open the picker: ' + ((e && e.message) || e); } };
    drop.onclick = async () => { try { const r = await nv.pick(); folders.length = 0; fbar.innerHTML = ''; files = r.items.map(i => ({ name: i.name, size: i.size, _uri: i.uri, _outRel: '' })); drawList(); note(); } catch (e) { fail(e); } };
    if (t.folder) folderBtn = h('button', { className: 'mini', textContent: '📁 Add a folder (tap again to add more)', onclick: async () => {
      try {
        const r = await nv.pickFolder();
        if (!r.items.length) { msg.className = 'msg er'; msg.textContent = 'No videos found in "' + r.folder + '".'; return; }
        if (folders.some(F => F.outRel === r.outRel)) { msg.className = 'msg er'; msg.textContent = '"' + r.folder + '" is already in the list.'; return; }
        if (!folders.length) files = [];   // leave single-file mode
        folders.push(r); rebuild();
      } catch (e) { fail(e); }
    } });
    if (folderBtn) folderBtn._extra = fbar;
  } else if (t.folder) {  /* desktop browsers / desktop apps: choose a folder, take every video in it */
    const fin = h('input', { type: 'file', hidden: true }); fin.webkitdirectory = true; fin.multiple = true;
    fin.onchange = () => {
      const allowed = new Set(t.accept.split(',').map(x => x.trim().replace('.', '').toLowerCase()));
      const list2 = [...fin.files].filter(f => allowed.has(ext(f.name)));
      if (!list2.length) { msg.className = 'msg er'; msg.textContent = 'No videos found in that folder.'; return; }
      files = list2; drawList(); msg.className = 'msg'; msg.textContent = files.length + ' videos selected (' + sizeTxt(files.reduce((a, f) => a + f.size, 0)) + ' in total)';
    };
    folderBtn = h('button', { className: 'mini', textContent: '📁 Choose a whole folder', onclick: () => fin.click() });
    folderBtn._extra = fin;
  }
  if (!t.noFile) panel.append(drop, input, list);
  if (folderBtn) { drop.after(folderBtn); if (folderBtn._extra) drop.after(folderBtn, folderBtn._extra); }
  list.style.cssText = 'max-height:220px;overflow:auto';

  const getters = {}, selects = {};
  (t.options || []).forEach(op => {
    const wrap = h('div', { className: 'f' }); wrap.append(h('label', { className: 'o', textContent: op.label + (op.required ? ' *' : '') }));
    if (op.type === 'select') { const s = h('select'); op.options.forEach(v => s.append(h('option', { value: v, textContent: v, selected: v === op.default }))); wrap.append(s); getters[op.id] = () => s.value; selects[op.id] = s; if (op.onChange) s.onchange = () => op.onChange(s.value, (id, v) => { if (selects[id]) selects[id].value = v; }); }
    else if (op.type === 'textarea') { const i = h('textarea', { rows: 5, value: op.default ?? '', placeholder: op.placeholder || '' }); i.style.cssText = 'width:100%;padding:9px;border-radius:8px;border:1px solid var(--bd);background:var(--bg);color:var(--tx);font:inherit'; wrap.append(i); getters[op.id] = () => i.value; }
    else if (op.type === 'checkbox') { const i = h('input', { type: 'checkbox', checked: !!op.default }); i.style.width = 'auto'; wrap.append(i); getters[op.id] = () => i.checked; }
    else if (op.type === 'file') { const i = h('input', { type: 'file', accept: op.accept }); wrap.append(i); getters[op.id] = () => i.files[0] || null; }
    else if (op.type === 'sigpad') {
      const c = h('canvas', { className: 'sig', width: 720, height: 280 }), ctx = c.getContext('2d'); let drawing = false, dirty = false;
      ctx.lineWidth = 5; ctx.lineCap = 'round'; ctx.strokeStyle = '#111';
      const pt = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
      c.onpointerdown = e => { drawing = true; c.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pt(e)); };
      c.onpointermove = e => { if (drawing) { ctx.lineTo(...pt(e)); ctx.stroke(); dirty = true; } };
      c.onpointerup = () => drawing = false;
      const clr = h('button', { className: 'mini', textContent: 'Clear', onclick: () => { ctx.clearRect(0, 0, c.width, c.height); dirty = false; } });
      wrap.append(c, clr); getters[op.id] = () => dirty ? new Promise(r => c.toBlob(r, 'image/png')) : null;
    } else { const i = h('input', { type: op.type === 'number' ? 'number' : op.type === 'color' ? 'color' : 'text', value: op.default ?? '', placeholder: op.placeholder || '' }); if (op.type === 'number') i.step = 'any'; wrap.append(i); getters[op.id] = () => i.value; }
    if ((op.webOnly && nv) || (op.nativeOnly && !nv)) wrap.hidden = true;  /* option that does not apply to this engine */
    panel.append(wrap);
  });

  const go = h('button', { className: 'go', textContent: 'Convert / Apply' }), msg = h('div', { className: 'msg' }), res = h('div', { className: 'res' });
  go.onclick = async () => {
    res.innerHTML = ''; msg.className = 'msg'; msg.textContent = ''; msg.style.whiteSpace = '';
    const need = t.noFile ? 0 : (t.min || 1);
    if (files.length < need) { msg.className = 'msg er'; msg.textContent = need > 1 ? `Add at least ${need} files.` : 'Choose a file first.'; return; }
    const o = {};
    for (const op of t.options || []) {
      o[op.id] = await getters[op.id]();
      if (op.required && !o[op.id] && o[op.id] !== 0) { msg.className = 'msg er'; msg.textContent = `"${op.label}" is required.`; return; }
    }
    const cbtn = h('button', { textContent: 'Cancel', hidden: true }); res.append(cbtn);
    go.disabled = true; msg.textContent = 'Working…';
    try {
      const ctx = { say: m => { msg.className = 'msg'; msg.style.whiteSpace = 'pre-wrap'; msg.textContent = m; }, pct: p => { msg.textContent = 'Working… ' + Math.round(p * 100) + '%'; },
        onCancel: fn => { cbtn.hidden = false; cbtn.onclick = () => { cbtn.disabled = true; cbtn.textContent = 'Cancelling…'; fn(); }; } };
      const out = await t.run(files, o, ctx);
      const note = out.filter(x => typeof x === 'string').join('\n');
      out.filter(x => x && x.blob).forEach(r => {
        const a = h('button', { textContent: '⬇ Download ' + r.name + ' (' + (r.blob.size / 1024).toFixed(0) + ' KB)', onclick: () => saveFile(r.blob, r.name) });
        res.append(a);
      });
      out.filter(x => x && x.action).forEach(r => res.append(h('button', { textContent: r.action.label, onclick: async () => { try { await r.action.fn(); } catch (e) { msg.className = 'msg er'; msg.textContent = (e && e.message) || String(e); } } })));
      msg.className = 'msg ok'; msg.style.whiteSpace = 'pre-wrap'; msg.textContent = 'Done. ' + (note || 'Your file never left this device.');
    } catch (e) { console.error(e); msg.className = 'msg er'; msg.textContent = 'Failed: ' + (e.message || e); }
    cbtn.remove(); go.disabled = false;
  };
  panel.append(go, msg, res);
  $('#modal').hidden = false;
}
$('#close').onclick = () => $('#modal').hidden = true;
/* The dialog closes ONLY with the × button (no outside-click or Esc), so work is never lost by accident. */
renderGrid();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
