# DocForge

**Free, private PDF editor and file converter.** Every tool runs on your own device - files are never uploaded anywhere. One codebase ships as a website (PWA), Windows, macOS, Linux, Android and iOS apps.

## Tools
**Convert:** Images → PDF · PDF → Images · Word (DOCX) → PDF · Text/Markdown/HTML → PDF · PDF → Word (DOCX) · PDF → Text · DOCX → HTML/Text · Excel/CSV → PDF · Spreadsheet converter (XLSX ⇄ CSV ⇄ JSON ⇄ HTML ⇄ ODS ⇄ TSV) · Image converter/resizer (PNG/JPG/WebP)

**Edit PDF:** Merge · Split · Extract pages · Delete pages · Rotate · Reorder · Watermark · Page numbers · Add text · Add image/logo · Draw-and-place signature · Edit metadata · Compress

## Honest limits
- Conversions are **text-focused**: DOCX/HTML → PDF and PDF → DOCX keep text, headings, lists and tables but not complex layout, fonts or embedded images.
- PDF → DOCX needs a PDF that contains real text (scanned PDFs have none; there is no OCR).
- Text in generated PDFs uses standard Latin fonts; characters outside them become `?`.
- *Compress* re-renders pages as JPEG images (text becomes non-selectable) - best for scans.
- No password protect/unlock, no PPTX, no OCR yet. Contributions welcome.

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

Layout: `web/` (the app) · `desktop/` (Electron) · `mobile/` (Capacitor) · `.github/workflows/release.yml`.
Build locally: `cd desktop && npm install && npm run dist`.

MIT licensed.
