/* DocForge document scanner: photo -> perspective-corrected, enhanced page(s) -> PDF / images (+ optional OCR). */
const SCAN = (() => {
  const MAXSRC = 2400, FILTERS = ['Enhanced colour', 'Black & white', 'Grayscale', 'Original'];
  const cv = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const ctx2 = c => c.getContext('2d', { willReadFrequently: true });

  async function fileToCanvas(file) {
    const img = await loadImage(file), W = img.naturalWidth, H = img.naturalHeight, s = Math.min(1, MAXSRC / Math.max(W, H));
    const c = cv(Math.round(W * s), Math.round(H * s)); ctx2(c).drawImage(img, 0, 0, c.width, c.height); return c;
  }
  function rotate(c, dir) {
    const r = cv(c.height, c.width), x = ctx2(r); x.translate(r.width / 2, r.height / 2); x.rotate(dir * Math.PI / 2); x.drawImage(c, -c.width / 2, -c.height / 2); return r;
  }
  function otsu(hist, total) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let wB = 0, sB = 0, best = 0, th = 128;
    for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = t; } }
    return th;
  }
  /** Simple paper finder: bounding box of the bright region. Corners are normalised 0..1 (TL,TR,BR,BL). */
  function autoCorners(c) {
    const s = 200 / Math.max(c.width, c.height), w = Math.max(8, Math.round(c.width * s)), h = Math.max(8, Math.round(c.height * s));
    const t = cv(w, h), x = ctx2(t); x.drawImage(c, 0, 0, w, h); const d = x.getImageData(0, 0, w, h).data;
    const g = new Uint8Array(w * h), hist = new Array(256).fill(0);
    for (let i = 0; i < w * h; i++) { g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; hist[g[i]]++; }
    const th = otsu(hist, w * h), rows = new Array(h).fill(0), cols = new Array(w).fill(0);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) if (g[y * w + xx] > th) { rows[y]++; cols[xx]++; }
    const ry = rows.map(v => v > w * 0.3), rx = cols.map(v => v > h * 0.3);
    const y0 = ry.indexOf(true), y1 = ry.lastIndexOf(true), x0 = rx.indexOf(true), x1 = rx.lastIndexOf(true);
    let a = 0.04, b = 0.04, e = 0.96, f = 0.96;
    if (y0 >= 0 && x0 >= 0 && (x1 - x0) * (y1 - y0) > 0.2 * w * h && !(x1 - x0 > 0.97 * w && y1 - y0 > 0.97 * h)) { a = x0 / w; b = y0 / h; e = (x1 + 1) / w; f = (y1 + 1) / h; }
    return [{ x: a, y: b }, { x: e, y: b }, { x: e, y: f }, { x: a, y: f }];
  }
  /** Perspective-correct crop of the quad into an upright rectangle. */
  function warp(src, n, maxDim = 2200) {
    const P = n.map(p => ({ x: p.x * src.width, y: p.y * src.height })), D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const w = Math.max(D(P[0], P[1]), D(P[3], P[2])), h = Math.max(D(P[0], P[3]), D(P[1], P[2])), s = Math.min(1, maxDim / Math.max(w, h));
    const ow = Math.max(1, Math.round(w * s)), oh = Math.max(1, Math.round(h * s)), [p0, p1, p2, p3] = P;
    const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, dx3 = p0.x - p1.x + p2.x - p3.x, dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, dy3 = p0.y - p1.y + p2.y - p3.y;
    let g = 0, k = 0; if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) { const den = dx1 * dy2 - dx2 * dy1; g = (dx3 * dy2 - dx2 * dy3) / den; k = (dx1 * dy3 - dx3 * dy1) / den; }
    const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + k * p3.x, c = p0.x, d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + k * p3.y, f = p0.y;
    const S = ctx2(src).getImageData(0, 0, src.width, src.height).data, sw = src.width, sh = src.height, out = cv(ow, oh), ox = ctx2(out), od = ox.createImageData(ow, oh), O = od.data;
    for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
      const u = ow > 1 ? x / (ow - 1) : 0, v = oh > 1 ? y / (oh - 1) : 0, q = g * u + k * v + 1;
      let sx = (a * u + b * v + c) / q, sy = (d * u + e * v + f) / q; sx = Math.min(sw - 1.001, Math.max(0, sx)); sy = Math.min(sh - 1.001, Math.max(0, sy));
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0, i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (y * ow + x) * 4;
      for (let ch = 0; ch < 3; ch++) O[o + ch] = S[i00 + ch] * (1 - fx) * (1 - fy) + S[i10 + ch] * fx * (1 - fy) + S[i01 + ch] * (1 - fx) * fy + S[i11 + ch] * fx * fy;
      O[o + 3] = 255;
    }
    ox.putImageData(od, 0, 0); return out;
  }
  /** Flatten uneven lighting/shadows, then apply the chosen look. */
  function enhance(c, mode) {
    if (mode === 'Original') return c;
    const w = c.width, h = c.height, x = ctx2(c), id = x.getImageData(0, 0, w, h), D = id.data;
    if (mode === 'Grayscale') { for (let i = 0; i < D.length; i += 4) D[i] = D[i + 1] = D[i + 2] = 0.299 * D[i] + 0.587 * D[i + 1] + 0.114 * D[i + 2]; x.putImageData(id, 0, 0); return c; }
    const bs = Math.max(8, Math.round(Math.max(w, h) / 40)), bw = Math.ceil(w / bs), bh = Math.ceil(h / bs), mx = new Uint8ClampedArray(bw * bh * 3);
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) { const bi = ((yy / bs | 0) * bw + (xx / bs | 0)) * 3, i = (yy * w + xx) * 4; for (let ch = 0; ch < 3; ch++) if (D[i + ch] > mx[bi + ch]) mx[bi + ch] = D[i + ch]; }
    const small = cv(bw, bh), sx = ctx2(small), sd = sx.createImageData(bw, bh); for (let i = 0; i < bw * bh; i++) { sd.data[i * 4] = mx[i * 3]; sd.data[i * 4 + 1] = mx[i * 3 + 1]; sd.data[i * 4 + 2] = mx[i * 3 + 2]; sd.data[i * 4 + 3] = 255; } sx.putImageData(sd, 0, 0);
    const big = cv(w, h), bx = ctx2(big); bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = 'high'; bx.drawImage(small, 0, 0, w, h); const B = bx.getImageData(0, 0, w, h).data;
    const bw_ = mode === 'Black & white';
    for (let i = 0; i < D.length; i += 4) {
      const bl = Math.max(60, 0.299 * B[i] + 0.587 * B[i + 1] + 0.114 * B[i + 2]), gain = 255 / bl;
      if (bw_) { const l = (0.299 * D[i] + 0.587 * D[i + 1] + 0.114 * D[i + 2]) * gain, v = l < 165 ? Math.max(0, l - 40) * 0.6 : 255; D[i] = D[i + 1] = D[i + 2] = v > 235 ? 255 : v; }
      else for (let ch = 0; ch < 3; ch++) { const v = (D[i + ch] * gain - 35) * (255 / 205); D[i + ch] = v < 0 ? 0 : v > 255 ? 255 : v; }
    }
    x.putImageData(id, 0, 0); return c;
  }
  function render(page, mode) { return enhance(warp(page.src, page.corners), mode); }

  /* ---------- UI ---------- */
  function mount(panel, api) {
    const { h, saveFile } = api, pages = [];
    const status = h('div', { className: 'msg' }), results = h('div', { className: 'res' });
    const camIn = h('input', { type: 'file', accept: 'image/*', hidden: true }); camIn.setAttribute('capture', 'environment');
    const galIn = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    const row = h('div', { className: 'row' }, h('button', { className: 'go', textContent: '📷 Scan with camera', onclick: () => camIn.click() }), h('button', { className: 'go alt', textContent: '🖼️ Add from gallery', onclick: () => galIn.click() }));
    const list = h('div', { className: 'thumbs' });
    const filter = h('select'); FILTERS.forEach(f => filter.append(h('option', { value: f, textContent: f })));
    const outFmt = h('select'); ['PDF', 'JPG images', 'PNG images'].forEach(f => outFmt.append(h('option', { value: f, textContent: f })));
    const ocrBox = h('input', { type: 'checkbox' }), flat = h('select'); ['A4 page', 'Fit to scan'].forEach(f => flat.append(h('option', { value: f, textContent: f })));
    const exportBtn = h('button', { className: 'go', textContent: 'Save scan', disabled: true });
    const lab = (t, el) => h('div', { className: 'f' }, h('label', { className: 'o', textContent: t }), el);
    panel.append(h('p', { className: 'd', textContent: 'Photograph a document or pick pictures. Drag the corners to crop, choose a look, then save as PDF or images. Nothing is uploaded.' }),
      row, camIn, galIn, list, lab('Look', filter), lab('Save as', outFmt), lab('PDF page size', flat),
      h('label', { className: 'o chk' }, ocrBox, ' Make text searchable (OCR, English; slower)'), exportBtn, status, results);

    async function add(files) {
      for (const f0 of files) {
        status.textContent = 'Reading photo…'; const f = f0;
        try { const src = await fileToCanvas(await snapshot(f0)); pages.push({ src, corners: autoCorners(src) }); } catch (e) { status.className = 'msg er'; status.textContent = (e && e.message && /DocForge/.test(e.message)) ? e.message : 'Could not read ' + f.name; return; }
      }
      status.textContent = ''; draw();
    }
    camIn.onchange = async () => { await add([...camIn.files]); camIn.value = ''; };
    galIn.onchange = async () => { await add([...galIn.files]); galIn.value = ''; };

    function draw() {
      list.innerHTML = ''; exportBtn.disabled = !pages.length;
      pages.forEach((p, i) => {
        const t = render(p, 'Original'), th = cv(110, Math.round(110 * t.height / t.width)); ctx2(th).drawImage(t, 0, 0, th.width, th.height);
        const mv = (d) => () => { const j = i + d; if (j >= 0 && j < pages.length) { [pages[i], pages[j]] = [pages[j], pages[i]]; draw(); } };
        list.append(h('div', { className: 'thumb' }, th, h('div', { className: 'tb' },
          h('button', { textContent: '✂️', title: 'Adjust crop', onclick: () => crop(p) }), h('button', { textContent: '⟲', title: 'Rotate left', onclick: () => { p.src = rotate(p.src, -1); p.corners = autoCorners(p.src); draw(); } }),
          h('button', { textContent: '⟳', title: 'Rotate right', onclick: () => { p.src = rotate(p.src, 1); p.corners = autoCorners(p.src); draw(); } }),
          h('button', { textContent: '◀', onclick: mv(-1) }), h('button', { textContent: '▶', onclick: mv(1) }), h('button', { textContent: '✕', title: 'Delete', onclick: () => { pages.splice(i, 1); draw(); } }))));
      });
    }
    function crop(p) {
      const W = Math.min(520, window.innerWidth - 60), sc = W / p.src.width, c = cv(W, Math.round(p.src.height * sc)), x = c.getContext('2d');
      const ov = h('div', { className: 'cropov' }); let drag = -1;
      const paint = () => { x.drawImage(p.src, 0, 0, c.width, c.height); x.lineWidth = 2; x.strokeStyle = '#4f46e5'; x.fillStyle = 'rgba(79,70,229,.15)'; x.beginPath(); p.corners.forEach((q, i) => i ? x.lineTo(q.x * c.width, q.y * c.height) : x.moveTo(q.x * c.width, q.y * c.height)); x.closePath(); x.fill(); x.stroke(); x.fillStyle = '#4f46e5'; p.corners.forEach(q => { x.beginPath(); x.arc(q.x * c.width, q.y * c.height, 11, 0, 7); x.fill(); }); };
      const pos = e => { const r = c.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
      c.style.touchAction = 'none'; c.style.maxWidth = '100%';
      c.onpointerdown = e => { const m = pos(e); let best = 1e9; p.corners.forEach((q, i) => { const d = Math.hypot((q.x - m.x) * c.width, (q.y - m.y) * c.height); if (d < best) { best = d; drag = i; } }); if (best > 40) drag = -1; else c.setPointerCapture(e.pointerId); };
      c.onpointermove = e => { if (drag >= 0) { p.corners[drag] = pos(e); paint(); } }; c.onpointerup = () => drag = -1;
      ov.append(c, h('div', { className: 'row' },
        h('button', { className: 'mini', textContent: 'Auto-detect', onclick: () => { p.corners = autoCorners(p.src); paint(); } }),
        h('button', { className: 'mini', textContent: 'Whole photo', onclick: () => { p.corners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]; paint(); } }),
        h('button', { className: 'go', textContent: 'Done', onclick: () => { ov.remove(); draw(); } })));
      panel.prepend(ov); paint();
    }

    exportBtn.onclick = async () => {
      exportBtn.disabled = true; results.innerHTML = ''; status.className = 'msg'; const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      try {
        const outs = []; for (let i = 0; i < pages.length; i++) { status.textContent = `Processing page ${i + 1} of ${pages.length}…`; await new Promise(r => setTimeout(r, 20)); outs.push(render(pages[i], filter.value)); }
        const files = [];
        if (outFmt.value === 'PDF') {
          let bytes, ocrText = '';
          if (ocrBox.checked && flat.value === 'A4 page') { /* searchable path uses page-width scaling */ }
          if (ocrBox.checked) { const r = await searchablePdf(outs, { say: t => status.textContent = t, pct: () => {} }, true); bytes = r.bytes; ocrText = r.texts.join('\n\n'); files.push(ok(`scan-${stamp}.txt`, new Blob([ocrText], { type: 'text/plain' }))); }
          else {
            const doc = await PDFDocument.create();
            for (const c of outs) {
              const jpg = await doc.embedJpg(new Uint8Array(await (await canvasBlob(c, 'image/jpeg', 0.9)).arrayBuffer()));
              if (flat.value === 'Fit to scan') doc.addPage([c.width * 0.75, c.height * 0.75]).drawImage(jpg, { x: 0, y: 0, width: c.width * 0.75, height: c.height * 0.75 });
              else { const s = Math.min(595 / c.width, 842 / c.height), w = c.width * s, hh = c.height * s; doc.addPage([595, 842]).drawImage(jpg, { x: (595 - w) / 2, y: (842 - hh) / 2, width: w, height: hh }); }
            }
            bytes = await doc.save();
          }
          files.unshift(ok(`scan-${stamp}.pdf`, blobOf(bytes, PDF)));
        } else {
          const type = outFmt.value === 'PNG images' ? 'image/png' : 'image/jpeg', e = type === 'image/png' ? 'png' : 'jpg';
          for (let i = 0; i < outs.length; i++) files.push(ok(`scan-${stamp}-${i + 1}.${e}`, await canvasBlob(outs[i], type, 0.92)));
        }
        status.className = 'msg ok'; status.textContent = 'Done. Your scan never left this device.';
        (files.length > 3 ? [ok(`scan-${stamp}.zip`, await zipOf(files))] : files).forEach(r => results.append(h('button', { textContent: `⬇ Download ${r.name} (${(r.blob.size / 1024).toFixed(0)} KB)`, onclick: () => saveFile(r.blob, r.name) })));
      } catch (e) { console.error(e); status.className = 'msg er'; status.textContent = 'Failed: ' + (e.message || e); }
      exportBtn.disabled = false;
    };
  }
  return { fileToCanvas, autoCorners, warp, enhance, rotate, mount };
})();

TOOLS.unshift({ id: 'scan', group: 'scan', icon: '📷', title: 'Document scanner', desc: 'Scan paper with your camera: auto-crop, enhance, multi-page → PDF or images.', custom: SCAN.mount });
