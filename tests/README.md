# Foldr tests

| Command | Suite | Runner |
| --- | --- | --- |
| `npm run test:unit` | `tests/unit/` — pure logic | `node --test` |
| `npm run test:integration` | `tests/integration/` — real PDF operations and the server | `node --test` |
| `npm run test:browser` | `tests/browser/` — end-to-end in headless Chromium | Playwright |
| `npm run test:dist` | the browser suite against the built `dist/` (what Vercel serves) | Playwright |

All dev tooling (Playwright, `pdfjs-dist` for Node-side verification) is in `devDependencies`. The production app doesn't load it.

## Unit (`tests/unit/`)

- **page-ranges**: syntax, whitespace, dash variants, descending ranges, page 0, negatives, invalid syntax (never evaluated), empty entries, out-of-range pages, duplicate behaviour (rejected in extract mode, allowed when overlapping in range mode), chunking, labels.
- **page-order**: reordering (including the 3‑1‑4‑2 case), block moves, deletion, combined reorder and delete, rotation on top of existing rotation, reset, no input mutation, undo/redo, refusing empty exports.
- **filenames-format**: sanitising (paths, reserved and control characters, bidi overrides, HTML), unique names, default output names, byte/percent formatting, honest size-change direction.
- **scan**: perspective mapping, corner ordering and rotation, page detection on a synthetic photo (and no false positives on flat or noisy images), warping, shadow removal, black-and-white and colour filters, 1-bit packing.
- **gif-maker**: output sizes (longest side capped, never enlarged, even), frame times and boomerang order, GIF delays that keep the speed right, trim limits, crop fitting, moving and resizing within the frame, black-bar detection and merging, caption wrapping and shrinking, size estimates and choosing a Small file step, MP4 bitrate, and frames encoded with gifenc as the worker does (header, size, looping, per-frame delays).
- **audio-extract**: float to 16-bit conversion with clipping and mono mixing, silence detection, WAV headers and interleaving, size estimates for MP3 and WAV, output names and durations.
- **mp4-mux**: the MP4 writer's box structure (ftyp, moov before mdat), timescale and duration, avcC, sample durations, key frames, sample sizes, and a chunk offset that points at the first sample.
- **to-markdown**: the ZIP reader (stored and deflated entries, an entry that inflates past its declared size is stopped), the XML/HTML parser (namespaces, CDATA, entities, implied end tags, raw script text), escaping, inline formatting, tables and fences; HTML (headings, lists, links, code, quotes, tables, unsafe links dropped); CSV with quoted fields and delimiter detection; JSON; XML, RSS and Atom; Word (headings, bold/italic, links, bullet and numbered lists, tables, footnotes, deleted text left out); PowerPoint (slide order, titles, bullets, tables, notes); Excel (shared and inline strings, dates, percentages, booleans, floating-point noise); EPUB (spine order, metadata); PDF layout (headings by size, paragraphs, hyphenation, lists, OCR pages); photo EXIF with GPS; ID3 and WAV tags; format detection from names and bytes. The documents are built in code by [fixtures/documents.js](fixtures/documents.js).
- **image-pdf**: which pictures Images to PDF accepts; page layout (picture size at 96 ppi shrunk to fit A4, A4 and Letter with margins, landscape pages for landscape pictures); reading a JPEG's size, colour components and EXIF orientation, and which JPEGs go in byte for byte; render sizes capped to what a canvas can hold; result names.
- **ocr-pdf**: which pages count as scans; the text-layer matrix for every rotation (corners land on the crop box as displayed); result names and page lists.
- **tool-search**: plain words find tools without their names ("rotate" finds Organize PDF, "mp3" Video to Audio), every word must match, title matches first, case and accents ignored, nothing for empty or unknown words; every tool has a short summary and keywords, and the Popular tab stays small.
- **sign-fill**: page sizes and the displayed bottom-left corner for every rotation with an offset crop box; widget rectangles shown on the page and placed back; which text the standard font can write; keeping items on the page; result names; trimming a signature to its ink and making paper transparent.
- **validation-zip**: `%PDF-` signature detection, EOF marker, misleading MIME types, size limits, CRC-32, and a ZIP archive checked with `unzip -t`.

## Integration (`tests/integration/`)

Output files are reopened with **PDF.js** (independent of pdf-lib, which wrote them) to check page text, order, sizes and rotation.

- **operations**: inspection (including inherited rotation), feature detection, encrypted, corrupt, empty and truncated inputs; merge (order, sizes, orientation, rotation, images not rasterised, metadata, sources untouched); split (selection order, single page, every page, overlapping ranges, duplicates, rotation, out-of-range); organize/rotate (reorder, delete, combined, both directions, existing and inherited rotation, bookmarks and form fields kept, deleted pages removed from the file, empty and invalid plans).
- **compress**: text-heavy PDF shrinks more than 50% with identical text; duplicate images merged; an already-compact file is reported honestly; images untouched in lossless mode; the lossy pipeline (via a stub codec) chooses the right images, sizes and quality, keeps images when there is no gain, survives decode failures; PNG predictor decoding; unsafe images skipped.
- **images-to-pdf**: pages in order with the right sizes, a JPEG's data copied unchanged, PNG transparency kept as a soft mask, picture-sized pages, no images and damaged ones refused by name.
- **ocr**: text layers line up with pages turned 0, 90, 180 and 270 degrees with an offset crop box (positions read back with PDF.js); other pages and their text are kept; a text layer that isn't a PDF is refused.
- **sign-fill**: form fields read with labels, values, options and pages (read-only fields marked, PDFs without a form untouched); fields filled and kept editable, or locked into the page; text a field can't hold refused by name; a signature and text placed upright where they were put on a page turned with /Rotate 90 (positions read back with PDF.js).
- **scan**: page layout (auto, A4, Letter), JPEG and 1-bit pages read back with PDF.js, empty and broken input.
- **server**: CSP and security headers, 405 for upload-capable methods, service worker content-hash stamping, immutable vendor caching, manifest, no directory listing, dotfiles or traversal. The precache list must exactly match the app files, and a static scan of client code checks for network APIs, storage APIs, `eval` and HTML injection sinks.

Fixtures in `tests/fixtures/pdf/` are generated by `npm run fixtures` ([fixtures/generate.js](fixtures/generate.js) documents each one). The video in `tests/fixtures/videos/` is recorded in Chromium by [fixtures/generate-video.js](fixtures/generate-video.js).

## Browser (`tests/browser/`, Playwright + Chromium)

Every test fails on any console error, page error, failed request, cross-origin request or non-GET request.

- **workflows**: the home screen's Popular tab, category tabs (arrow keys, the chosen tab kept on return) and search (plain words, no results, Escape, Enter opens the best match); the old Rotate Pages link opening Organize PDF; tool navigation without reloads and with Back/Forward; handing files over from the home screen; unsaved-work warning (Stay/Leave); invalid, empty, encrypted and corrupt files; merge with reordering, renaming and download verification; split (extract, invalid-input messages, ranges, ZIP contents, every page); organize with toolbar, keyboard and mouse drag and drop, delete and undo, rotate and export; refusing to delete every page; lazy thumbnails for a 200-page file; rotate in Organize PDF (inherited rotation, a page's own rotate button, reset); compress (Balanced really shrinks, Smaller warns and converts lossless images, honest reporting when a file can't shrink); cancellation and retry.
- **scan**: importing a photo (edges found, cropped page shape), each look, corner editor, rotate/reorder/delete, unsaved-work warning, non-image files refused, capturing with Chromium's fake camera, photos dropped on the home screen offered only to the image tools.
- **gif-maker**: a letterboxed WebM with no stored duration (bars cropped out automatically), captions, square crop, trimming with the keyboard, a downloaded GIF checked for size and looping, settings kept after Change settings; a boomerang under a 1 MB Small file limit; an MP4 for Instagram (skipped where Chromium has no H.264 encoder) that plays back with moov before mdat; non-video and broken files refused; a video dropped on the home screen offered to the GIF Maker (and Video to Audio).
- **video-to-audio**: a WebM with a 440 Hz tone saved as a 128 kbps MP3 (frame sync and size checked) and as a mono WAV (header, length and that it isn't silent); a video with no soundtrack explained; offered for videos on the home screen.
- **to-markdown**: a Word document converted and downloaded as `.md`; six files at once (PowerPoint, Excel, EPUB, CSV, HTML, JSON) with a preview of each and a ZIP; a PDF's text; a ZIP of mixed files (each converted under its own heading, junk skipped, unreadable files listed, a GPS location pointed out); English text recognised in a picture; files that can't be converted explained; a document chosen on the home screen offered to To Markdown.
- **convert**: Images to PDF with a PNG, a JPEG and a HEIC on A4 with a margin, reordered, the JPEG embedded byte for byte; one PDF per picture-sized image, non-images skipped; PDF to Images with chosen pages as PNGs at 72 ppi (an inherited rotation drawn landscape, an invalid page explained, a ZIP of the results) and a whole document as 150 ppi JPGs; an encrypted PDF refused; pictures and PDFs on the home screen offered to the converters.
- **ocr-pdf**: a PDF with a typed page, a scanned page and a scanned page turned with /Rotate 90, made searchable with real text recognition (the scanned pages' words found by PDF.js, the typed page untouched, rotation kept); a PDF that's already searchable; an encrypted PDF refused.
- **sign-fill**: a form filled in, signed by drawing with the mouse, moved with the keyboard and dated, then reopened with pdf-lib (values kept, one signature image, the date as text) and edited again; text, non-Latin writing and a removed checkmark on a PDF without a form; non-Latin writing refused in a form field; a typed blue signature on a rotated page.
- **pwa**: service worker install; offline reload, merge, previews and the offline fallback page; Cache Storage holds no documents; update flow (new version installs side by side, old cache removed after Reload); manifest icons. Also mobile layout (no horizontal scroll, controls of at least 44 px, tap to select) under Pixel 7 emulation, accessible names, roving tabindex, keyboard selection and moves, screen-reader announcements, dialog Escape and focus return, and filenames rendered as text.

## Results

Last full run (Node 22.18.0, Playwright 1.64.1, Chromium 156, macOS):

- `npm test`: **107 passed, 0 failed** (53 unit, 54 integration)
- `npm run test:browser`: **29 passed, 0 failed** (28 desktop Chromium, 1 mobile emulation)

## Manual checklist (not automated)

Run `npm start` (or `HOST=0.0.0.0 npm start` for phones; installing and offline use on a phone need HTTPS, for example through a tunnel).

- [ ] **Firefox and Safari (macOS and iOS):** each tool end to end; Compress offers lossy levels on Safari 16.4+.
- [ ] **Install** from Chrome's address bar or menu, and with "Add to Home Screen" on iOS/Android. The app opens standalone with the right icon and name.
- [ ] **Touch drag and drop:** on a real phone, drag a page by its grip and check that the page still scrolls when dragging elsewhere.
- [ ] **Screen reader:** with VoiceOver or NVDA, select files, hear validation results, move pages with Alt+arrows, and hear progress and "ready" announcements.
- [ ] **Real-world documents:** scanned PDFs (JPEG 2000/JBIG2), CJK text, form PDFs, signed PDFs (warning shown), owner-password PDFs (rejected), very large files (> 200 MB shows the confirmation).
- [ ] **Scanning on a real phone:** live outline follows the page; photos are sharp; Share opens the system sheet (iOS and Android); camera permission denied shows the fallback.
- [ ] **Low-memory device:** a large merge on an older phone either completes or fails with the memory message, without hanging.
- [ ] **iOS download behaviour** for single PDFs and ZIP.
- [ ] **GIF Maker on real devices:** an iPhone video (HEVC, and "Most Compatible" H.264) in Safari and Chrome; the GIF and MP4 sent through iMessage and Instagram DMs play and loop; Share opens the system sheet with the GIF.
- [ ] **Video to Audio on real devices:** an iPhone MOV (AAC) in Safari, an MP4 from Android, and a WebM screen recording; the MP3 plays in Music/Files and in a car or Bluetooth speaker; a 30+ minute video asks first and finishes on a laptop.
- [ ] **DevTools → Network** while processing: only GET requests to the same origin, and none at all after the first load.
