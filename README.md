# DocForge

**Free, private PDF editor and file converter.** Every tool runs on your own device - files are never uploaded anywhere. One codebase ships as a website (PWA), Windows, macOS, Linux, Android and iOS apps.

## Editors (the main event)
- **PDF editor (visual)** - open a PDF and edit it like a document: see every page, **click existing text to change it**, add text boxes (font, size, colour, bold/italic), highlight, draw, rectangles/ellipses/lines/arrows, **white-out**, **redact** (black boxes, made permanent), insert images, draw & place your **signature**, undo/redo, zoom, and a page sidebar to **reorder, rotate, duplicate, insert blank and delete pages**.
- **Document editor (Word-style)** - fonts, sizes, bold/italic/underline, colours, headings, lists, alignment, tables, images, links. Opens `.docx/.txt/.md/.html`; saves **DOCX**, PDF, HTML or text.

**Editor limits (honest):** PDFs are not reflowable like Word files. "Edit existing text" covers the line with a box and puts an editable line of the same size on top, using built-in fonts (Helvetica/Times/Courier, Latin characters only), so the font may differ from the original and scanned PDFs have no text to edit (run OCR first). Covered text stays inside the file unless you accept the "remove original text" prompt on save; **redaction always removes it** (those pages become images).

## Tools (all run on your device)
**Scan:** Document scanner (camera or photos → perspective crop, enhance / B&W, multi-page → PDF or images, optional OCR) · OCR: image / scanned PDF → text or *searchable* PDF (English)

**Convert:** Images → PDF · PDF → Images · Word (DOCX) → PDF · Text/Markdown/HTML → PDF · PDF → Word · PDF → Text · DOCX → HTML/Text · Excel/CSV → PDF · Spreadsheet converter (XLSX ⇄ CSV ⇄ JSON ⇄ HTML ⇄ ODS ⇄ TSV)

**PDF tools:** Merge · Split · Extract · Delete · Rotate · Reorder · Watermark · Page numbers · Add text · Add image/logo · Sign · Edit metadata · Compress · Crop margins · Fill forms · PDF info

**Video & Audio:** Video compressor with 7 modes - *near-lossless (CRF 18)*, *high quality*, *balanced*, *small*, *tiny (WhatsApp)*, *target file size (MB)* and *lossless repack* - plus resolution / frame-rate / audio / speed controls · Trim video · Video → GIF · Audio extract / convert / compress (MP3, M4A, WAV)

**Images:** Image converter & resizer · Image compressor (target KB, strips EXIF/GPS) · Photo editor (rotate, flip, crop, brightness, contrast, B&W) · Passport / ID photo sheet (4×6 in)

**Utilities:** QR code generator (link, text, Wi-Fi) · Zip / Unzip · File checksum (SHA-256/SHA-1) · Word & reading-time counter

## Honest limits
- Conversions are **text-focused**: DOCX/HTML → PDF and PDF → DOCX keep text, headings, lists and tables but not complex layout, fonts or embedded images.
- PDF → DOCX needs a PDF with real text; for scans run **OCR** first.
- OCR is English only (more languages can be added by bundling extra `.traineddata` files).
- Video runs through ffmpeg compiled to WebAssembly: it works offline but is **slow** (roughly 5x slower than real time for 540p on a laptop; slower on phones). Best for clips of a few minutes. First use downloads/caches a ~30 MB engine. The scanner's auto-crop is simple - drag the corners for tricky photos.
- Generated PDFs use standard Latin fonts; other characters become `?`. *Compress PDF* turns pages into images.
- No password protect/unlock, no PPTX.

## Run it
```bash
cd web && python -m http.server 8080     # then open http://localhost:8080
```
No build step. Libraries are vendored in `web/vendor` (pdf-lib, pdf.js, mammoth, docx, JSZip, SheetJS - all open source).

## Apps (built by GitHub Actions on every `v*` tag → Releases)
| Platform | Artifact | Notes |
|---|---|---|
| Windows | `.exe` installer + portable | unsigned - SmartScreen may warn |
| macOS | `.dmg` / `.zip` | unsigned - right-click → Open |
| Linux | `.AppImage`, `.deb` | |
| Android | `DocForge-android.apk` | debug-signed, sideload only |
| iOS | `DocForge-ios-simulator.zip` | **Simulator build only.** Installing on a real iPhone/App Store needs an Apple Developer account + signing. |
| Any | Install as PWA from the website | "Add to Home Screen" / "Install app" - works on iOS, Android, desktop |

Publishing to Google Play and earning from the app: see [docs/PLAY_STORE_GUIDE.md](docs/PLAY_STORE_GUIDE.md). Privacy policy: `web/privacy.html`.

Layout: `web/` (the app) · `desktop/` (Electron) · `mobile/` (Capacitor) · `.github/workflows/release.yml`.
Build locally: `cd desktop && npm install && npm run dist`.

MIT licensed.
