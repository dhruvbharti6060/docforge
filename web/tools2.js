/* DocForge tools, part 2: video/audio (ffmpeg.wasm), OCR, images, utilities, extra PDF tools. */
const NOCTX = { say() {}, pct() {} };
const abs = p => new URL(p, location.href).href;
const loadScriptOnce = src => new Promise((res, rej) => {
  if (document.querySelector(`script[data-s="${src}"]`)) return res();
  const s = document.createElement('script'); s.src = src; s.dataset.s = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.append(s);
});
const fmtMB = b => (b / 1048576).toFixed(b < 10485760 ? 2 : 1) + ' MB';
const pctOf = (a, b) => Math.round((1 - a / b) * 100);

/* ---------- ffmpeg.wasm ---------- */
let _ff = null, _ffCtx = NOCTX, _ffLog = [];
async function getFF(ctx) {
  _ffCtx = ctx;
  if (_ff) return _ff;
  ctx.say('Loading the video engine (one-time download, ~30 MB, then cached)…');
  await loadScriptOnce('vendor/ffmpeg/ffmpeg.js');
  const ff = new FFmpegWASM.FFmpeg();
  ff.on('progress', ({ progress }) => { if (progress >= 0 && progress <= 1) _ffCtx.pct(progress); });
  ff.on('log', ({ message }) => { _ffLog.push(message); if (_ffLog.length > 40) _ffLog.shift(); });
  await ff.load({ coreURL: abs('vendor/ffmpeg/ffmpeg-core.js'), wasmURL: abs('vendor/ffmpeg/ffmpeg-core.wasm') });
  return (_ff = ff);
}
const MEMHINT = 'Ran out of memory while writing the result. The browser engine can hold roughly 2 GB of output. Pick a smaller preset (or a target size / lower resolution), or trim the video first. For multi-GB videos, a desktop video tool is a better fit.';
async function runFF(file, buildArgs, outName, ctx) {
  const ff = await getFF(ctx);
  _ffLog = [];
  /* Mount the file read-only (WORKERFS): ffmpeg reads it from disk on demand, so a 10 GB video
     does NOT get copied into RAM. Only the (much smaller) output lives in memory. */
  const leaf = 'in.' + (ext(file.name) || 'bin'), inName = '/in/' + leaf;
  try { await ff.createDir('/in'); } catch {}
  await ff.mount('WORKERFS', { files: [new File([file], leaf, { type: file.type })] }, '/in');
  ctx.say('Processing… (large videos take a while; keep this window open)');
  let code;
  try { code = await ff.exec(buildArgs(inName)); }
  catch (e) { try { ff.terminate(); } catch {} _ff = null; throw new Error(/memory|alloc/i.test(e.message || '') ? MEMHINT : 'Processing stopped: ' + (e.message || e)); }
  finally { try { await ff.unmount('/in'); } catch {} }
  if (code !== 0) { const tail = _ffLog.slice(-3).join(' '); try { ff.terminate(); } catch {} _ff = null; throw new Error(/out of memory|cannot allocate|memory access out of bounds|alloc/i.test(tail) ? MEMHINT : 'Could not process this file (unsupported codec or corrupt file). ' + tail); }
  let data;
  let exists = true; try { exists = (await ff.listDir('/')).some(d => d.name === outName); } catch {}
  try { if (!exists) throw new Error('no output'); data = await ff.readFile(outName); } catch (e) { try { ff.terminate(); } catch {} _ff = null; throw new Error(exists ? MEMHINT : 'Could not process this file (unsupported codec or corrupt file). ' + _ffLog.slice(-3).join(' ')); }
  try { await ff.deleteFile(outName); } catch {}
  return new Blob([data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)]);
}
function mediaDuration(file) {
  return new Promise(res => {
    const v = document.createElement('video'); v.preload = 'metadata'; const u = URL.createObjectURL(file);
    v.onloadedmetadata = () => { res(isFinite(v.duration) ? v.duration : 0); URL.revokeObjectURL(u); };
    v.onerror = () => { res(0); URL.revokeObjectURL(u); }; v.src = u;
  });
}

const VPRESETS = {
  'Near-lossless: looks identical, smaller file (CRF 18)': { crf: 18, ab: '192k' },
  'High quality: tiny quality loss (CRF 23)': { crf: 23, ab: '160k' },
  'Balanced: great for sharing (CRF 28, max 720p)': { crf: 28, h: 720, ab: '128k' },
  'Small: noticeably softer (CRF 32, max 480p)': { crf: 32, h: 480, ab: '96k' },
  'Tiny: WhatsApp / email (CRF 36, max 360p)': { crf: 36, h: 360, ab: '64k', mono: true },
  'Target file size (set the MB below)': { target: true, ab: '96k' },
  'Lossless repack: strip metadata only, zero quality change': { copy: true },
};
/* Android app: compress with the phone's own hardware encoder (no RAM limit, works for huge files). */
/* The app has no Capacitor JS bundle, only the native bridge: plugins live on Capacitor.Plugins, events via Capacitor.addListener. */
const nativeVideo = () => {
  try {
    const C = window.Capacitor;
    if (!(C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.NativeVideo)) return null;
    const P = C.Plugins.NativeVideo;
    return { pick: () => P.pick(), compress: a => P.compress(a), cancel: () => P.cancel(), pickFolder: () => P.pickFolder(), keepAwake: a => P.keepAwake(a), watchState: () => P.watchState(), watchPick: a => P.watchPick(a), watchRemove: a => P.watchRemove(a), watchSettings: a => P.watchSettings(a), watchEnable: a => P.watchEnable(a), watchScan: a => P.watchScan(a), watchClearLog: () => P.watchClearLog(), openBatterySettings: () => P.openBatterySettings(), openVideo: a => P.openVideo(a), shareVideo: a => P.shareVideo(a), addListener: async (ev, fn) => C.addListener('NativeVideo', ev, fn) };
  } catch { return null; }
};
async function nativeCompress(files, o, P, ctx) {
  const nv = nativeVideo(), batch = files.length > 1;
  const mm = s => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const toMs = s => { s = String(s || '').trim(); if (!s) return 0; const p = s.split(':').map(Number); if (p.some(isNaN)) throw new Error('Trim times must look like 90 or 1:30'); return Math.round(p.reduce((a, v) => a * 60 + v, 0) * 1000); };
  const startMs = toMs(o.trimStart), endMs = toMs(o.trimEnd);
  if (endMs && endMs <= startMs) throw new Error('Trim end must be after trim start.');
  if (batch && (startMs || endMs)) throw new Error('Trim works on one video at a time. Clear the trim fields to compress several videos.');
  const ab = o.audio === 'preset default' ? P.ab : o.audio;
  const base = { startMs, endMs, codec: /265/.test(o.codec || '') ? 'h265' : 'h264', copy: !!P.copy, crf: P.crf || 28, targetMB: P.target ? (+o.target || 10) : 0,
    h: (o.maxh === 'preset default' ? P.h : o.maxh === 'original' ? 0 : +o.maxh) || 0, fps: o.fps === 'original' ? 0 : +o.fps,
    noAudio: o.audio === 'remove audio', audioBps: ab && ab !== 'remove audio' ? parseInt(ab) * 1000 : 128000, screenOn: !batch };
  const delOrig = !!o.deleteOriginal && !startMs && !endMs;   // a trimmed copy is NOT a replacement for the original
  /* group the queue by output folder (one group per chosen folder, in the order they were added) */
  const groups = []; const gOf = new Map();
  files.forEach(f => { const k = f._outRel || ''; if (!gOf.has(k)) { gOf.set(k, { key: k, name: f._folderName || '', files: [], done: 0, fail: 0, del: 0, inB: 0, outB: 0, kept: [], failed: [] }); groups.push(gOf.get(k)); } gOf.get(k).files.push(f); });
  let label = '', cancelled = false, note = '', lastUri = null, doneN = 0;
  const sub = await nv.addListener('progress', e => {
    const el = Math.round((e.elapsedMs || 0) / 1000);
    ctx.say(label + 'Compressing on your phone: ' + (e.pct >= 0 ? Math.round(e.pct) + '% · ' : '') + fmtMB(e.outBytes || 0) + ' written · ' + mm(el) + ' elapsed' + ((e.outBytes || 0) === 0 && el > 20 ? '\n(starting up… the first output can take a minute for big videos)' : ''));
  });
  if (ctx.onCancel) ctx.onCancel(() => { cancelled = true; nv.cancel(); });
  try { await nv.keepAwake({ on: true }); } catch {}   // keep running with the screen off (overnight)
  try {
    for (let gi = 0; gi < groups.length && !cancelled; gi++) {
      const G = groups[gi];
      for (let i = 0; i < G.files.length && !cancelled; i++) {
        const f = G.files[i];
        const where = (groups.length > 1 ? `Folder ${gi + 1} of ${groups.length} (${G.name}) · ` : '') + (batch ? `Video ${i + 1} of ${G.files.length}` : '');
        label = (batch ? where + ': ' + f.name : '') + (batch ? '\n' : '');
        const args = { ...base, uri: f._uri, name: f.name, outRel: G.key, deleteOriginal: delOrig, label: where || f.name };
        try {
          let r;
          try { r = await nv.compress(args); }
          catch (e) {
            if (args.codec === 'h265' && !/cancel/i.test((e && e.message) || '')) { ctx.say(label + 'This phone cannot encode H.265, switching to H.264…'); args.codec = 'h264'; base.codec = 'h264'; note = ' (H.265 was not available, used H.264)'; r = await nv.compress(args); }
            else throw e;
          }
          lastUri = r.uri; G.done++; doneN++; G.inB += r.inSize || 0; G.outB += r.outSize || 0; G.where = r.where || G.where;
          if (r.deleted) G.del++; else if (delOrig) G.kept.push(f.name + ' (' + (r.deleteNote || 'not deleted') + ')');
          if (!batch) G.single = 'Saved to ' + r.where + '\n' + fmtMB(r.inSize) + ' → ' + fmtMB(r.outSize) + (r.inSize ? ' (' + pctOf(r.outSize, r.inSize) + '% smaller).' : '.') + (delOrig ? (r.deleted ? '\nThe original was deleted.' : '\nThe original was kept: ' + (r.deleteNote || 'not deleted') + '.') : '') + note;
        } catch (e) {
          const m = (e && e.message) || String(e);
          if (/cancel/i.test(m)) { cancelled = true; break; }
          G.fail++; G.failed.push(f.name + ': ' + m);
          if (!batch) throw e;
        }
      }
    }
  } finally {
    try { await nv.keepAwake({ on: false, summary: batch ? (cancelled ? 'Stopped: ' : 'Finished: ') + doneN + ' of ' + files.length + ' videos compressed' : '' }); } catch {}
    try { sub.remove(); } catch {}
  }
  if (!batch) {
    const G = groups[0];
    if (cancelled && !G.done) return ['Cancelled.'];
    const out = [G.single];
    if (lastUri) out.push({ action: { label: '▶ Open video', fn: () => nv.openVideo({ uri: lastUri }) } }, { action: { label: '↗ Share video', fn: () => nv.shareVideo({ uri: lastUri }) } });
    return out;
  }
  const totIn = groups.reduce((a, g) => a + g.inB, 0), totOut = groups.reduce((a, g) => a + g.outB, 0), totDel = groups.reduce((a, g) => a + g.del, 0);
  const lines = [(cancelled ? 'Stopped after ' : 'Finished ') + doneN + ' of ' + files.length + ' videos' + (groups.length > 1 ? ' in ' + groups.length + ' folders' : '') + '. ' + (doneN ? fmtMB(totIn) + ' → ' + fmtMB(totOut) + (totIn ? ' (' + pctOf(totOut, totIn) + '% smaller)' : '') + '.' : '') + (delOrig ? ' Originals deleted: ' + totDel + ' of ' + doneN + '.' : '') + note];
  groups.forEach(G => {
    lines.push('\n' + (G.name || 'Videos') + ' → ' + (G.key || 'Movies/DocForge') + ': ' + G.done + ' of ' + G.files.length + ' done' + (G.done ? ', ' + fmtMB(G.inB) + ' → ' + fmtMB(G.outB) : '') + (delOrig ? ', ' + G.del + ' originals deleted' : ''));
    if (G.failed.length) lines.push('  Could not process (originals NOT deleted):\n  ' + G.failed.join('\n  '));
    if (G.kept.length) lines.push('  Originals kept:\n  ' + G.kept.join('\n  '));
  });
  return [lines.join('\n')];
}
const keepExt = n => (['mp4', 'mov', 'm4v', 'mkv', 'webm'].includes(ext(n)) ? ext(n) : 'mkv');
const videoAccept = '.mp4,.mov,.mkv,.webm,.avi,.m4v,.3gp,.flv,.wmv,.mpg,.mpeg,.ts';

/* ---------- OCR (tesseract.js, English) ---------- */
let _ocr = null;
async function getOCR(ctx) {
  if (_ocr) return _ocr;
  ctx.say('Loading text-recognition engine…');
  await loadScriptOnce('vendor/ocr/tesseract.min.js');
  _ocr = await Tesseract.createWorker('eng', 1, {
    workerPath: abs('vendor/ocr/worker.min.js'), corePath: abs('vendor/ocr'), langPath: abs('vendor/ocr'), gzip: true, workerBlobURL: false,
    logger: m => { if (m.status === 'recognizing text') ctx.pct(m.progress); },
  });
  return _ocr;
}
async function ocrCanvas(canvas, ctx = NOCTX) {
  const w = await getOCR(ctx);
  const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
  let words = data.words || (data.blocks || []).flatMap(b => b.paragraphs || []).flatMap(p => p.lines || []).flatMap(l => l.words || []);
  return { text: data.text || '', words: words.filter(x => x.text && x.bbox) };
}
function addInvisibleText(page, font, words, scale, pageH) {
  for (const wd of words) {
    const t = [...wd.text].map(ch => { try { font.encodeText(ch); return ch; } catch { return ''; } }).join('');
    if (!t) continue;
    const hgt = Math.max(2, (wd.bbox.y1 - wd.bbox.y0) * scale);
    page.drawText(t, { x: wd.bbox.x0 * scale, y: pageH - wd.bbox.y1 * scale, size: hgt * 0.85, font, opacity: 0 });
  }
}
async function canvasesFromFile(file, scale = 2) {
  if (ext(file.name) === 'pdf') {
    const pdf = await pdfjsDoc(file), out = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i), vp = page.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; out.push(c);
    }
    return out;
  }
  const img = await loadImage(file), c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); return [c];
}
async function searchablePdf(canvases, ctx, ocr = true) {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica), texts = [];
  for (let i = 0; i < canvases.length; i++) {
    const c = canvases[i]; ctx.say(`Page ${i + 1} of ${canvases.length}…`);
    const jpg = await doc.embedJpg(new Uint8Array(await (await canvasBlob(c, 'image/jpeg', 0.88)).arrayBuffer()));
    const pw = 595, s = pw / c.width, ph = c.height * s, page = doc.addPage([pw, ph]);
    page.drawImage(jpg, { x: 0, y: 0, width: pw, height: ph });
    if (ocr) { const r = await ocrCanvas(c, ctx); texts.push(r.text); addInvisibleText(page, font, r.words, s, ph); }
  }
  return { bytes: await doc.save(), texts };
}

async function compressOneWeb(f, o, P, ctx, batch) {
  const dur = P.target ? await mediaDuration(f) : 0;
  if (P.target && !dur) throw new Error('Could not read the video length for a target size. Pick another preset.');
  const kept = keepExt(f.name), out = P.copy ? 'out.' + kept : 'out.mp4';
  const blob = await runFF(f, inName => {
    if (P.copy) return ['-i', inName, '-c', 'copy', '-map_metadata', '-1', ...(kept === 'mp4' || kept === 'mov' || kept === 'm4v' ? ['-movflags', '+faststart'] : []), out];
    const a = ['-i', inName, '-c:v', 'libx264', '-preset', o.speed, '-pix_fmt', 'yuv420p'];
    const h = o.maxh === 'preset default' ? P.h : o.maxh === 'original' ? 0 : +o.maxh;
    const vf = []; if (h) vf.push(`scale=-2:'min(ih,${h})'`); if (o.fps !== 'original') vf.push('fps=' + o.fps);
    if (vf.length) a.push('-vf', vf.join(','));
    if (P.target) {
      const ab = 96, total = (+o.target || 10) * 8 * 1024 * 0.93 / dur, vk = Math.max(80, Math.round(total - ab));
      a.push('-b:v', vk + 'k', '-maxrate', Math.round(vk * 1.5) + 'k', '-bufsize', vk * 2 + 'k');
    } else a.push('-crf', String(P.crf));
    if (o.audio === 'remove audio') a.push('-an'); else a.push('-c:a', 'aac', '-b:a', o.audio === 'preset default' ? P.ab : o.audio, ...(P.mono ? ['-ac', '1'] : []));
    a.push('-movflags', '+faststart', out); return a;
  }, out, ctx);
  if (blob.size >= f.size && !P.target && !P.copy) return [ok(base(f.name) + '.' + ext(f.name), f), `${batch ? f.name + ': ' : ''}This video is already well compressed (${fmtMB(f.size)}); the original is returned unchanged. Try a smaller preset.`];
  return [ok(base(f.name) + (P.copy ? '-repacked.' + kept : '-compressed.mp4'), blob), `${batch ? f.name + ': ' : ''}${fmtMB(f.size)} → ${fmtMB(blob.size)} (${pctOf(blob.size, f.size)}% smaller).`];
}

/* ---------- registry additions ---------- */
TOOLS.push(
  /* ===== video & audio ===== */
  { id: 'vcompress', group: 'media', icon: '🎬', title: 'Video compressor', desc: 'Shrink videos: from near-lossless to tiny, or hit a target size.', accept: videoAccept, nativePick: true, multiple: true, folder: true,
    options: [
      { id: 'preset', label: 'Quality / size preset', type: 'select', options: Object.keys(VPRESETS), default: Object.keys(VPRESETS)[0],
        onChange: (v, set) => set('maxh', VPRESETS[v] && VPRESETS[v].h ? 'preset default' : 'original') },
      { id: 'target', label: 'Target size in MB (for "Target file size")', type: 'number', default: 10 },
      { id: 'maxh', label: 'Max resolution', type: 'select', options: ['preset default', 'original', '1080', '720', '480', '360'], default: 'original' },
      { id: 'fps', label: 'Frame rate', type: 'select', options: ['original', '30', '24', '15'], default: 'original' },
      { id: 'audio', label: 'Audio', type: 'select', options: ['preset default', 'remove audio', '192k', '128k', '96k', '64k'], default: 'preset default' },
      { id: 'deleteOriginal', label: 'Delete each original after it is compressed successfully (never if it fails; not when trimming)', type: 'checkbox', default: true, nativeOnly: true },
      { id: 'codec', label: 'Video codec', type: 'select', options: ['H.264 (works everywhere)', 'H.265 / HEVC (about 35% smaller, newer phones)'], default: 'H.264 (works everywhere)', nativeOnly: true },
      { id: 'trimStart', label: 'Trim: start (optional, e.g. 1:30)', type: 'text', default: '', nativeOnly: true },
      { id: 'trimEnd', label: 'Trim: end (optional)', type: 'text', default: '', nativeOnly: true },
      { id: 'speed', label: 'Encoding speed (slower = smaller file)', type: 'select', options: ['ultrafast', 'veryfast', 'medium'], default: 'ultrafast', webOnly: true },
    ],
    async run(files, o, ctx = NOCTX) {
      const P = VPRESETS[o.preset] || VPRESETS[Object.keys(VPRESETS)[0]];
      if (files[0]._uri) return nativeCompress(files, o, P, ctx);
      const results = [];
      for (let i = 0; i < files.length; i++) {
        if (files.length > 1) ctx.say(`Video ${i + 1} of ${files.length}: ${files[i].name}`);
        try { results.push(...(await compressOneWeb(files[i], o, P, ctx, files.length > 1))); }
        catch (e) { if (files.length === 1) throw e; results.push(files[i].name + ': ' + e.message); }
      }
      return results;
    } },
  { id: 'vtrim', group: 'media', icon: '✂️', title: 'Trim / cut video', desc: 'Keep only a section of a video.', accept: videoAccept,
    options: [{ id: 'start', label: 'Start (seconds or mm:ss)', type: 'text', default: '0' }, { id: 'end', label: 'End (seconds or mm:ss)', type: 'text', required: true }, { id: 'precise', label: 'Frame-accurate (re-encodes, slower)', type: 'checkbox', default: false }],
    async run(files, o, ctx = NOCTX) {
      const f = files[0], e = o.precise ? 'mp4' : keepExt(f.name), out = 'out.' + e;
      const blob = await runFF(f, i => ['-ss', o.start || '0', '-to', o.end, '-i', i, ...(o.precise ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-c:a', 'aac'] : ['-c', 'copy']), out], out, ctx);
      return [ok(base(f.name) + '-trim.' + e, blob), fmtMB(blob.size)];
    } },
  { id: 'vgif', group: 'media', icon: '🎞️', title: 'Video → GIF', desc: 'Turn a clip into an animated GIF.', accept: videoAccept,
    options: [{ id: 'start', label: 'Start (seconds)', type: 'number', default: 0 }, { id: 'dur', label: 'Length (seconds)', type: 'number', default: 5 }, { id: 'fps', label: 'Frames per second', type: 'number', default: 12 }, { id: 'w', label: 'Width (px)', type: 'number', default: 480 }],
    async run(files, o, ctx = NOCTX) {
      const f = files[0], out = 'out.gif';
      const blob = await runFF(f, i => ['-ss', String(o.start || 0), '-t', String(o.dur || 5), '-i', i, '-vf', `fps=${+o.fps || 12},scale=${+o.w || 480}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`, '-loop', '0', out], out, ctx);
      return [ok(base(f.name) + '.gif', blob), fmtMB(blob.size)];
    } },
  { id: 'audio', group: 'media', icon: '🎵', title: 'Audio extract / convert / compress', desc: 'Get MP3 from a video, or convert and shrink any audio.', accept: videoAccept + ',.mp3,.m4a,.wav,.ogg,.aac,.flac,.opus,.wma',
    options: [{ id: 'fmt', label: 'Output format', type: 'select', options: ['mp3', 'm4a', 'wav'], default: 'mp3' }, { id: 'br', label: 'Bitrate (lower = smaller file)', type: 'select', options: ['64k', '96k', '128k', '192k', '256k', '320k'], default: '128k' }],
    async run(files, o, ctx = NOCTX) {
      const f = files[0], out = 'out.' + o.fmt, codec = { mp3: ['-c:a', 'libmp3lame', '-b:a', o.br], m4a: ['-c:a', 'aac', '-b:a', o.br], wav: ['-c:a', 'pcm_s16le'] }[o.fmt];
      const blob = await runFF(f, i => ['-i', i, '-vn', ...codec, out], out, ctx);
      return [ok(base(f.name) + '.' + o.fmt, blob), `${fmtMB(f.size)} → ${fmtMB(blob.size)}`];
    } },

  /* ===== OCR ===== */
  { id: 'ocr', group: 'scan', icon: '🔍', title: 'OCR: image / scanned PDF → text', desc: 'Read text from photos and scans; make PDFs searchable (English).', accept: imgAccept + ',.pdf', multiple: true,
    options: [{ id: 'out', label: 'Output', type: 'select', options: ['Searchable PDF', 'Text (.txt)', 'Both'], default: 'Both' }],
    async run(files, o, ctx = NOCTX) {
      const res = [], all = [];
      for (const f of files) {
        const cs = await canvasesFromFile(f, 2);
        const { bytes, texts } = await searchablePdf(cs, ctx, true);
        if (o.out !== 'Text (.txt)') res.push(ok(base(f.name) + '-searchable.pdf', blobOf(bytes, PDF)));
        all.push(`=== ${f.name} ===\n` + texts.map((t, i) => `--- Page ${i + 1} ---\n${t.trim()}`).join('\n\n'));
      }
      if (o.out !== 'Searchable PDF') res.push(ok('ocr-text.txt', new Blob([all.join('\n\n')], { type: 'text/plain' })));
      return res;
    } },

  /* ===== images ===== */
  { id: 'imgcompress', group: 'image', icon: '📉', title: 'Image compressor', desc: 'Shrink photos to a target size (KB) or quality. Also removes GPS/EXIF.', accept: imgAccept, multiple: true,
    options: [{ id: 'kb', label: 'Target size per image (KB, 0 = use quality)', type: 'number', default: 200 }, { id: 'q', label: 'Quality if no target (0.1-1)', type: 'number', default: 0.75 }, { id: 'maxw', label: 'Max width px (0 = keep)', type: 'number', default: 0 }],
    async run(files, o) {
      const out = [], lines = [];
      for (const f of files) {
        const img = await loadImage(f); let s = +o.maxw > 0 && img.naturalWidth > +o.maxw ? +o.maxw / img.naturalWidth : 1, blob;
        for (let attempt = 0; attempt < 12; attempt++) {
          const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
          const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
          if (!(+o.kb > 0)) { blob = await canvasBlob(c, 'image/jpeg', +o.q || 0.75); break; }
          let q = 0.9; blob = await canvasBlob(c, 'image/jpeg', q);
          while (blob.size > o.kb * 1024 && q > 0.3) { q -= 0.1; blob = await canvasBlob(c, 'image/jpeg', q); }
          if (blob.size <= o.kb * 1024) break; s *= 0.85;
        }
        out.push(ok(base(f.name) + '-small.jpg', blob)); lines.push(`${f.name}: ${(f.size / 1024).toFixed(0)} KB → ${(blob.size / 1024).toFixed(0)} KB`);
      }
      return [...(out.length > 1 ? [ok('compressed-images.zip', await zipOf(out))] : out), lines.join('\n')];
    } },
  { id: 'imgedit', group: 'image', icon: '🖌️', title: 'Photo editor', desc: 'Rotate, flip, crop, brightness, contrast, black & white.', accept: imgAccept,
    options: [
      { id: 'rot', label: 'Rotate clockwise', type: 'select', options: ['0', '90', '180', '270'], default: '0' },
      { id: 'flip', label: 'Flip', type: 'select', options: ['none', 'horizontal', 'vertical'], default: 'none' },
      { id: 'crop', label: 'Crop each edge by (%)', type: 'number', default: 0 },
      { id: 'bri', label: 'Brightness (-100 to 100)', type: 'number', default: 0 },
      { id: 'con', label: 'Contrast (-100 to 100)', type: 'number', default: 0 },
      { id: 'bw', label: 'Black & white', type: 'checkbox', default: false },
      { id: 'fmt', label: 'Save as', type: 'select', options: ['jpg', 'png', 'webp'], default: 'jpg' }],
    async run(files, o) {
      const img = await loadImage(files[0]), cr = Math.min(45, Math.max(0, +o.crop || 0)) / 100;
      const sx = img.naturalWidth * cr, sy = img.naturalHeight * cr, sw = img.naturalWidth * (1 - 2 * cr), sh = img.naturalHeight * (1 - 2 * cr);
      const r = +o.rot, swap = r === 90 || r === 270, c = document.createElement('canvas'); c.width = Math.round(swap ? sh : sw); c.height = Math.round(swap ? sw : sh);
      const x = c.getContext('2d', { willReadFrequently: true }); x.translate(c.width / 2, c.height / 2); x.rotate(r * Math.PI / 180);
      x.scale(o.flip === 'horizontal' ? -1 : 1, o.flip === 'vertical' ? -1 : 1); x.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      if (+o.bri || +o.con || o.bw) {
        x.setTransform(1, 0, 0, 1, 0, 0); const id = x.getImageData(0, 0, c.width, c.height), d = id.data, b = (+o.bri || 0) * 2.55, k = 1 + (+o.con || 0) / 100;
        for (let i = 0; i < d.length; i += 4) {
          for (let j = 0; j < 3; j++) d[i + j] = Math.max(0, Math.min(255, (d[i + j] - 128) * k + 128 + b));
          if (o.bw) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        }
        x.putImageData(id, 0, 0);
      }
      return [ok(base(files[0].name) + '-edited.' + o.fmt, await canvasBlob(c, { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[o.fmt], 0.92))];
    } },
  { id: 'passport', group: 'image', icon: '🪪', title: 'Passport / ID photo sheet', desc: 'Crop a photo to passport size and tile it on a 4×6" print sheet.', accept: imgAccept,
    options: [{ id: 'size', label: 'Photo size', type: 'select', options: ['35 x 45 mm (India/UK/EU)', '51 x 51 mm (US 2x2 in)', '25 x 35 mm (small)', '33 x 48 mm (China)'], default: '35 x 45 mm (India/UK/EU)' }, { id: 'bias', label: 'Move crop up (+) / down (-) in % (to keep head in frame)', type: 'number', default: 10 }, { id: 'gap', label: 'Gap between photos (px @300dpi)', type: 'number', default: 12 }],
    async run(files, o) {
      const m = o.size.match(/(\d+) x (\d+)/), pw = Math.round(m[1] / 25.4 * 300), ph = Math.round(m[2] / 25.4 * 300), img = await loadImage(files[0]);
      const ratio = pw / ph; let sw = img.naturalWidth, sh = sw / ratio; if (sh > img.naturalHeight) { sh = img.naturalHeight; sw = sh * ratio; }
      const sx = (img.naturalWidth - sw) / 2, sy = Math.max(0, Math.min(img.naturalHeight - sh, (img.naturalHeight - sh) / 2 - sh * (+o.bias || 0) / 100));
      const one = document.createElement('canvas'); one.width = pw; one.height = ph; one.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, pw, ph);
      const W = 1800, H = 1200, gap = +o.gap || 0, cols = Math.max(1, Math.floor((W + gap) / (pw + gap))), rows = Math.max(1, Math.floor((H + gap) / (ph + gap)));
      const sheet = document.createElement('canvas'); sheet.width = W; sheet.height = H; const x = sheet.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
      const ox = (W - (cols * pw + (cols - 1) * gap)) / 2, oy = (H - (rows * ph + (rows - 1) * gap)) / 2;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) x.drawImage(one, ox + c * (pw + gap), oy + r * (ph + gap));
      return [ok('passport-sheet-4x6.jpg', await canvasBlob(sheet, 'image/jpeg', 0.95)), ok('passport-single.jpg', await canvasBlob(one, 'image/jpeg', 0.95)), `${cols * rows} photos per 4x6 inch sheet. Print at 100% / actual size.`];
    } },

  /* ===== utilities ===== */
  { id: 'qr', group: 'util', icon: '▦', title: 'QR code generator', desc: 'Make a QR code for a link, text or Wi-Fi.', noFile: true,
    options: [{ id: 'kind', label: 'Type', type: 'select', options: ['Text / link', 'Wi-Fi'], default: 'Text / link' }, { id: 'text', label: 'Text, link, or Wi-Fi network name', type: 'text', required: true }, { id: 'pass', label: 'Wi-Fi password (Wi-Fi only)', type: 'text' }, { id: 'px', label: 'Image size (px)', type: 'number', default: 800 }],
    async run(_f, o) {
      const data = o.kind === 'Wi-Fi' ? `WIFI:T:${o.pass ? 'WPA' : 'nopass'};S:${o.text.replace(/([\\;,:"])/g, '\\$1')};P:${(o.pass || '').replace(/([\\;,:"])/g, '\\$1')};;` : o.text;
      const qr = qrcode(0, 'M'); qr.addData(data); qr.make();
      const n = qr.getModuleCount(), px = Math.max(200, +o.px || 800), cell = Math.floor(px / (n + 8)), size = cell * (n + 8);
      const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, size, size); x.fillStyle = '#000';
      for (let r = 0; r < n; r++) for (let q = 0; q < n; q++) if (qr.isDark(r, q)) x.fillRect((q + 4) * cell, (r + 4) * cell, cell, cell);
      return [ok('qr-code.png', await canvasBlob(c, 'image/png'))];
    } },
  { id: 'zip', group: 'util', icon: '🗃️', title: 'Zip files', desc: 'Pack several files into one .zip.', accept: '*', multiple: true, min: 1,
    async run(files) { return [ok('files.zip', await zipOf(files.map(f => ({ name: f.name, blob: f }))))]; } },
  { id: 'unzip', group: 'util', icon: '📂', title: 'Unzip', desc: 'Open a .zip and save its files.', accept: '.zip',
    async run(files) {
      const z = await JSZip.loadAsync(await buf(files[0])), out = [];
      for (const [name, e] of Object.entries(z.files)) if (!e.dir) out.push(ok(name.split('/').pop(), await e.async('blob')));
      if (!out.length) throw new Error('The zip is empty.');
      if (out.length > 30) throw new Error(`The zip has ${out.length} files; too many to list here.`);
      return out;
    } },
  { id: 'checksum', group: 'util', icon: '#️⃣', title: 'File checksum (SHA-256 / SHA-1)', desc: 'Verify a download or compare two files.', accept: '*', multiple: true,
    async run(files) {
      const hex = async (alg, b) => [...new Uint8Array(await crypto.subtle.digest(alg, b))].map(x => x.toString(16).padStart(2, '0')).join('');
      const lines = [];
      for (const f of files) { const b = await buf(f); lines.push(`${f.name} (${f.size} bytes)\n  SHA-256: ${await hex('SHA-256', b)}\n  SHA-1:   ${await hex('SHA-1', b)}`); }
      return [lines.join('\n\n')];
    } },
  { id: 'textstats', group: 'util', icon: '🔢', title: 'Word & reading-time counter', desc: 'Count words, characters and reading time of a text or Word file.', accept: '.txt,.md,.docx,.pdf,.html',
    async run(files) {
      const f = files[0], e = ext(f.name); let t;
      if (e === 'docx') t = (await mammoth.extractRawText({ arrayBuffer: await buf(f) })).value; else if (e === 'pdf') t = (await pdfPages(f)).flat().join('\n'); else t = await f.text();
      if (e === 'html') t = new DOMParser().parseFromString(t, 'text/html').body.textContent;
      const words = (t.match(/\S+/g) || []).length;
      return [`Words: ${words}\nCharacters: ${t.length} (${t.replace(/\s/g, '').length} without spaces)\nLines: ${t.split(/\r?\n/).length}\nReading time: ~${Math.max(1, Math.round(words / 200))} min · Speaking time: ~${Math.max(1, Math.round(words / 130))} min`];
    } },

  /* ===== more PDF tools ===== */
  { id: 'croppdf', group: 'pdf', icon: '📐', title: 'Crop PDF margins', desc: 'Trim white margins from every page.', accept: '.pdf',
    options: [{ id: 'm', label: 'Trim from every edge (points; 72 = 1 inch)', type: 'number', default: 36 }, rangeOpt()],
    async run(files, o) {
      const d = await loadPdf(files[0]), pages = d.getPages(), m = +o.m || 0;
      parseRanges(o.pages, pages.length).forEach(i => { const { width, height } = pages[i].getSize(); if (width <= 2 * m || height <= 2 * m) throw new Error('Margin is larger than the page.'); pages[i].setCropBox(m, m, width - 2 * m, height - 2 * m); });
      return [ok(base(files[0].name) + '-cropped.pdf', blobOf(await d.save(), PDF))];
    } },
  { id: 'fillform', group: 'pdf', icon: '📋', title: 'Fill PDF form', desc: 'Fill text fields and tick boxes in a fillable PDF.', accept: '.pdf',
    options: [{ id: 'vals', label: 'Values, one per line: Field name = value  (leave empty to list the fields)', type: 'textarea' }, { id: 'flat', label: 'Flatten (make non-editable)', type: 'checkbox', default: false }],
    async run(files, o) {
      const d = await loadPdf(files[0]), form = d.getForm(), fields = form.getFields();
      if (!fields.length) throw new Error('This PDF has no fillable form fields.');
      if (!o.vals.trim()) return ['Fields in this PDF:\n' + fields.map(f => `  ${f.getName()}  [${f.constructor.name.replace('PDF', '')}]`).join('\n') + '\n\nPaste "name = value" lines above and run again. Use "yes" to tick a checkbox.'];
      const done = [], miss = [];
      for (const line of o.vals.split('\n')) {
        const i = line.indexOf('='); if (i < 0) continue; const k = line.slice(0, i).trim(), v = line.slice(i + 1).trim(), f = fields.find(x => x.getName() === k);
        if (!f) { miss.push(k); continue; }
        const t = f.constructor.name;
        if (t === 'PDFTextField') f.setText(v); else if (t === 'PDFCheckBox') (/^(yes|true|1|x)$/i.test(v) ? f.check() : f.uncheck()); else if (t === 'PDFDropdown' || t === 'PDFRadioGroup') f.select(v); else { miss.push(k + ' (unsupported)'); continue; }
        done.push(k);
      }
      if (o.flat) form.flatten();
      return [ok(base(files[0].name) + '-filled.pdf', blobOf(await d.save(), PDF)), `Filled ${done.length} field(s).` + (miss.length ? ' Not found / unsupported: ' + miss.join(', ') : '')];
    } },
  { id: 'pdfinfo', group: 'pdf', icon: '🧾', title: 'PDF info', desc: 'Pages, page size, title, author, form fields.', accept: '.pdf',
    async run(files) {
      const d = await loadPdf(files[0]), p = d.getPage(0).getSize(), mm = v => (v / 72 * 25.4).toFixed(0);
      return [`File: ${files[0].name} (${fmtMB(files[0].size)})\nPages: ${d.getPageCount()}\nFirst page: ${mm(p.width)} x ${mm(p.height)} mm\nTitle: ${d.getTitle() || '-'}\nAuthor: ${d.getAuthor() || '-'}\nCreator: ${d.getCreator() || '-'}\nForm fields: ${d.getForm().getFields().length}`];
    } },
);
// regroup first-batch tools
TOOLS.forEach(t => { if (t.group === 'edit') t.group = 'pdf'; if (t.id === 'imgconv') t.group = 'image'; });
TOOLS.find(t => t.id === 'imgconv').desc = 'Convert between PNG, JPG and WebP; shrink big photos. Re-encoding also removes GPS/EXIF data.';


/* ---------- Android only: watch folders and auto-compress new videos in the background ---------- */
TOOLS.push({
  id: 'autowatch', group: 'media', icon: '🤖', nativeOnly: true,
  title: 'Auto-compress folders', desc: 'Pick folders: every NEW video that appears is compressed in the background, then the original is deleted.',
  custom(panel, { h }) {
    const nv = nativeVideo();
    const presetNames = Object.keys(VPRESETS).filter(k => VPRESETS[k].crf);
    const ctl = {};
    let state = { enabled: false, folders: [], settings: {}, log: [], status: '' }, busy = false;
    const field = (label, node) => { const w = h('div', { className: 'f' }); w.append(h('label', { className: 'o', textContent: label }), node); return w; };
    const select = (id, opts, def) => { const s = h('select'); opts.forEach(v => s.append(h('option', { value: v, textContent: v }))); s.value = def; s.onchange = () => { if (id === 'preset') ctl.maxh.value = VPRESETS[s.value] && VPRESETS[s.value].h ? 'preset default' : 'original'; save(); }; ctl[id] = s; return s; };
    const check = (id, def) => { const c = h('input', { type: 'checkbox', checked: def }); c.style.width = 'auto'; c.onchange = () => save(); ctl[id] = c; return c; };

    const statusBox = h('div', { className: 'msg' }), enableBtn = h('button', { className: 'go' }), folderBox = h('div', { className: 'fbar' });
    const logBox = h('pre'); logBox.style.cssText = 'max-height:200px;overflow:auto;white-space:pre-wrap;font-size:12px;background:var(--bg);border:1px solid var(--bd);border-radius:8px;padding:8px;margin:6px 0';
    const includeBox = check('include', false);

    const settingsObj = () => {
      const P = VPRESETS[ctl.preset.value] || VPRESETS[presetNames[0]], mh = ctl.maxh.value, au = ctl.audio.value;
      return { crf: P.crf, h: (mh === 'preset default' ? P.h : mh === 'original' ? 0 : +mh) || 0, fps: ctl.fps.value === 'original' ? 0 : +ctl.fps.value,
        codec: /265/.test(ctl.codec.value) ? 'h265' : 'h264', noAudio: au === 'remove audio',
        audioBps: (au === 'preset default' ? parseInt(P.ab) : au === 'remove audio' ? 128 : parseInt(au)) * 1000,
        duty: +ctl.duty.value.replace('%', ''), onlyCharging: ctl.charging.checked, deleteOriginal: ctl.del.checked,
        ui: { preset: ctl.preset.value, maxh: mh, fps: ctl.fps.value, codec: ctl.codec.value, audio: au, duty: ctl.duty.value } };
    };
    const save = async () => { try { apply(await nv.watchSettings(settingsObj()), false); } catch {} };
    const apply = (st, fillControls) => {
      state = st;
      if (fillControls) { const u = (st.settings && st.settings.ui) || {}; if (u.preset) { ctl.preset.value = u.preset; ctl.maxh.value = u.maxh; ctl.fps.value = u.fps; ctl.codec.value = u.codec; ctl.audio.value = u.audio; ctl.duty.value = u.duty; } if (st.settings && 'onlyCharging' in st.settings) { ctl.charging.checked = !!st.settings.onlyCharging; ctl.del.checked = st.settings.deleteOriginal !== false; } }
      enableBtn.textContent = st.enabled ? '⏸ Turn auto-compress OFF' : '▶ Turn auto-compress ON';
      statusBox.className = 'msg' + (st.enabled ? ' ok' : ''); statusBox.textContent = st.enabled ? (st.status || 'Starting…') : 'Auto-compress is OFF';
      folderBox.innerHTML = '';
      (st.folders || []).forEach(F => folderBox.append(h('span', { className: 'chip', textContent: '📁 ' + F.name + ' → ' + F.outRel + ' ' }, h('button', { textContent: '✕', title: 'Stop watching this folder', onclick: async () => { try { apply(await nv.watchRemove({ tree: F.tree }), false); } catch (e) { statusBox.textContent = e.message; } } }))));
      if (!(st.folders || []).length) folderBox.append(h('span', { className: 'note', textContent: 'No folders yet. Add one below.' }));
      logBox.textContent = (st.log || []).slice().reverse().join('\n') || 'Nothing has happened yet.';
    };
    const refresh = async () => { if (busy) return; try { apply(await nv.watchState(), false); } catch {} };

    const grid = h('div');
    grid.append(
      field('Quality / size', select('preset', presetNames, presetNames[0])),
      field('Max resolution', select('maxh', ['preset default', 'original', '1080', '720', '480', '360'], 'original')),
      field('Frame rate', select('fps', ['original', '30', '24', '15'], 'original')),
      field('Audio', select('audio', ['preset default', 'remove audio', '192k', '128k', '96k', '64k'], 'preset default')),
      field('Video codec', select('codec', ['H.264 (works everywhere)', 'H.265 / HEVC (about 35% smaller, newer phones)'], 'H.264 (works everywhere)')),
      field('How hard the phone works', select('duty', ['25%', '40%', '60%', '100%'], '40%')),
      field('Only while charging', check('charging', false)),
      field('Delete the original after a verified success', check('del', true)));

    const addBtn = h('button', { className: 'mini', textContent: '📁 Add a folder to watch', onclick: async () => {
      busy = true; try { apply(await nv.watchPick({ includeExisting: includeBox.checked }), false); } catch (e) { if (!/cancel/i.test((e && e.message) || '')) { statusBox.className = 'msg er'; statusBox.textContent = (e && e.message) || String(e); } } busy = false; } });
    enableBtn.onclick = async () => { busy = true; try { if (!state.folders.length && !state.enabled) { statusBox.className = 'msg er'; statusBox.textContent = 'Add a folder first.'; busy = false; return; } await save(); apply(await nv.watchEnable({ on: !state.enabled }), false); } catch (e) { statusBox.className = 'msg er'; statusBox.textContent = (e && e.message) || String(e); } busy = false; };

    panel.append(statusBox, enableBtn,
      h('p', { className: 'note', textContent: 'How it works: DocForge checks the folders every minute or so. A new video is compressed once it has finished being written, saved into "<Folder>-compressed", and its original is deleted only after the saved copy is verified. Videos already in a folder when you add it are left alone (unless you tick the box below). One video at a time, at low priority, with rests in between so your phone stays smooth.' }),
      h('h3', { textContent: 'Watched folders' }), folderBox,
      h('label', { className: 'o' }, includeBox, ' Also compress the videos already in the folder I add next'), addBtn,
      h('h3', { textContent: 'Settings' }), grid,
      h('div', { className: 'res' },
        h('button', { textContent: '🔄 Scan now', onclick: async () => { try { apply(await nv.watchScan({}), false); } catch {} } }),
        h('button', { textContent: '↻ Retry failed videos', onclick: async () => { try { apply(await nv.watchScan({ retryFailed: true }), false); } catch {} } }),
        h('button', { textContent: '🔋 Allow background running', onclick: () => nv.openBatterySettings() }),
        h('button', { textContent: 'Clear log', onclick: async () => { try { apply(await nv.watchClearLog(), false); } catch {} } })),
      h('p', { className: 'note', textContent: 'Tip: set DocForge to "Unrestricted" battery use and allow notifications, or Android may stop it. It only works while the DocForge background notification is showing.' }),
      h('h3', { textContent: 'Activity' }), logBox);

    (async () => {
      try {
        const st = await nv.watchState(); apply(st, true);
        if (!(st.settings && st.settings.ui)) await save();          // store the defaults on first open
        if (st.enabled) await nv.watchEnable({ on: true });          // make sure the background service is alive
      } catch (e) { statusBox.className = 'msg er'; statusBox.textContent = 'Auto-compress needs the Android app (' + ((e && e.message) || e) + ')'; }
    })();
    const timer = setInterval(() => { const m = document.getElementById('modal'); if (!document.body.contains(panel) || (m && m.hidden)) { clearInterval(timer); return; } refresh(); }, 3000);
  }
});
