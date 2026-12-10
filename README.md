# Foldr

Foldr is a free, privacy-first PDF toolbox that runs entirely in the browser. It merges, splits, organizes, rotates and compresses PDFs, scans paper documents into PDFs, fills in and signs PDFs, makes scanned PDFs searchable, turns pictures into PDFs and PDF pages into pictures, compresses images, makes GIFs from videos, saves the sound from videos as MP3 or WAV and converts documents to Markdown, on the user's own device: there are no uploads, accounts, watermarks, ads or tracking. It installs as a Progressive Web App (PWA) and keeps working offline.

The home screen opens on a **Popular** tab of the six most-used tools, with tabs for PDF, Images, Video & audio and Convert, and a search box that finds tools by plain words ("shrink", "jpg", "signature", "rotate"); Enter opens the best match ([core/tool-search.js](public/js/core/tool-search.js)). Dropping a file shows only the tools that can use it.

| Tool | What it does |
| --- | --- |
| **Merge PDFs** | Combines files in a chosen order. Real pages are copied, never rasterised. |
| **Split PDF** | Extracts selected pages (`1, 3, 5-8`), saves every page as its own file, or splits by ranges (`1-5, 6-10`). Several outputs can be downloaded as a ZIP. |
| **Organize PDF** | Visual thumbnail grid: rotate the whole document, selected pages or a single page (its own button), reorder (drag and drop, keyboard or toolbar) and delete, with undo/redo and a rotation reset. Rotation is written as `/Rotate`. Old `#/rotate` links (there used to be a separate Rotate Pages tool) open it. |
| **Compress PDF** | Lossless clean-up, plus two image re-encoding levels. Reports the real size change, including when the file gets larger. |
| **Sign & Fill PDF** | Fills in a PDF's form fields (text, checkboxes, radio buttons, dropdowns and lists) right on its pages, and adds signatures, initials, text, dates and checkmarks anywhere on them. A signature can be drawn, typed in a handwriting font or uploaded as a photo of ink on paper (the paper is made transparent); it stays in memory and isn't saved. Placed items can be dragged, resized and removed with a pointer or the keyboard. Positions are kept as fractions of the page as displayed and mapped through its rotation and crop box ([core/sign-fill.js](public/js/core/sign-fill.js), [operations/sign-fill.js](public/js/operations/sign-fill.js)). Text is written in Helvetica where it can be, and as a picture otherwise. Optionally locks the form (flattens it). Signatures are pictures, not certificate-based digital signatures, and the tool says so; it warns that changing a digitally signed PDF invalidates its signatures. |
| **Make PDF Searchable** | Recognises the English text on scanned pages (pages with fewer than 20 characters of text) and lays it over each page as invisible text, so it can be searched, selected and copied. The original pages, images, bookmarks, links and forms are kept exactly as they were, and pages that already have text are left alone. Pages are drawn upright at 300 ppi and read with Tesseract, the next page being drawn while one is read; the text is mapped back through each page's rotation and crop box ([core/ocr-pdf.js](public/js/core/ocr-pdf.js), [operations/ocr.js](public/js/operations/ocr.js)). Reports which pages were read, or that a PDF was already searchable. |
| **Images to PDF** | Puts JPEG, PNG, HEIC, WebP, GIF, BMP and AVIF pictures into a PDF, one per page, in a chosen order, or into one PDF each. Pages can match each picture (its size at 96 ppi, shrunk to fit A4) or be A4 or US Letter with an optional margin, turning to landscape for landscape pictures. Upright JPEGs and PNGs are embedded byte for byte, so nothing is lost; other formats, rotated photos and CMYK JPEGs are drawn upright and saved as a high-quality JPEG (or PNG with transparency) first. A GIF gives its first frame. |
| **PDF to Images** | Saves all pages of a PDF, or chosen ones (`1, 3, 5-8`), as JPG or PNG pictures at 72, 150 or 300 ppi, drawn by PDF.js with each page's own rotation. Pages too large for a browser canvas (16.7 million pixels) are saved at the highest resolution that fits, and the result says so. Several pictures can be downloaded as a ZIP. |
| **Scan Document** | Photographs pages with the camera (or imports photos), finds the page edges, straightens the page and removes shadows. Looks: Document (colour), Black & white (1-bit, sharpest and smallest), Greyscale, Original. Corners can be adjusted by hand. Optionally makes the text searchable (English OCR). The PDF can be downloaded or shared through the system share sheet. |
| **Compress Images** | Re-encodes JPEG, PNG, WebP, HEIC and other photos at three levels, optionally scales them down (4K to 800 px) and converts them to JPEG or WebP. An image that wouldn't get smaller (or, when only the quality changes, not at least 5% smaller) is kept exactly as it was, unless a different format was explicitly chosen. Re-encoding drops camera metadata such as GPS location. Several results can be downloaded as a ZIP. |
| **Remove Metadata** | Strips EXIF (including GPS location), XMP, IPTC, comments, text chunks and data after the image from JPEG, PNG and WebP files by rewriting the file's container; the compressed image data is copied byte for byte, so nothing is re-encoded ([core/image-metadata.js](public/js/core/image-metadata.js)). Colour profiles, transparency and animation are kept, and so is the EXIF orientation (written back as the only tag), so portrait photos stay upright. Extra MPF images, such as HDR gain maps, are dropped. HEIC photos are pointed to Compress Images, which converts them to JPEG without metadata. |
| **GIF Maker** | Turns up to 10 seconds of a video (MP4, MOV, WebM) into a GIF to send to friends. The clip is picked on a timeline; black bars are found and cropped out automatically, and the picture can be cropped to square, 4:3, 16:9 or freely. Optional top and bottom captions in a meme (bold capitals with an outline) or subtitle style. Loops normally or as a boomerang (forward, then backward). Output presets: **iMessage** (GIF, 480 px, 15 fps), **Instagram** (silent H.264 MP4, 720 px, 24 fps, where the browser can encode H.264) and **Small file** (the sharpest GIF under 1, 2, 5 or 10 MB). The estimated size updates as settings change. |
| **To Markdown** | Converts PDF, Word (DOCX), PowerPoint (PPTX), Excel (XLSX), EPUB, HTML, CSV/TSV, JSON, XML (RSS and Atom feeds as entries), plain text, images, audio and ZIP files to Markdown. Keeps headings, bold/italic, links, lists, tables, footnotes, slide titles and speaker notes. Images give their size and EXIF (camera, settings, date, GPS location) and, optionally, their English text read by OCR; scanned PDF pages are read the same way. Audio gives its tags (ID3, MP4, Vorbis comments, RIFF INFO) and details. ZIPs are converted file by file. Several files can be converted at once; results can be previewed, copied, or downloaded as `.md` files or a ZIP. |
| **Video to Audio** | Saves the soundtrack of a video (MP4, MOV, WebM) as an **MP3** (128, 192 or 320 kbps) or an uncompressed 16-bit **WAV**, in stereo or mono. The result can be played on the page before it's downloaded or shared. Points out a soundtrack that is silent, and explains when a video has no sound the browser can read. |

### How scanning works

- The live camera view outlines the page a few times a second from a 320 px copy of the frame. Photos are taken with `ImageCapture.takePhoto()` (full sensor resolution, autofocus) where available, otherwise from the video stream.
- Each photo is processed in a dedicated worker ([workers/scan-worker.js](public/js/workers/scan-worker.js)): page detection on a 480 px copy ([core/scan-geometry.js](public/js/core/scan-geometry.js)), then a perspective warp and the clean-up filters ([core/scan-enhance.js](public/js/core/scan-enhance.js)). The clean-up estimates the lighting as a smooth background map, divides it out so the paper is evenly white, stretches contrast and sharpens edges.
- Previews are rendered from a 1600 px working copy, so changing the look or crop is instant. The PDF is rendered from the original photos at 300 ppi (High) or 200 ppi (Standard). JPEG pages are embedded without re-encoding; black-and-white pages are 1-bit Flate images.
- **Make text searchable** runs [Tesseract.js](https://tesseract.projectnaptha.com/) 7 on each finished page in its own worker, overlapping with rendering the next page ([text-recognizer.js](public/js/text-recognizer.js)). Tesseract writes a one-page, text-only PDF per page (each word in an invisible glyphless font, stretched over the word in the image), and the PDF worker draws it over the scan as a Form XObject. The page looks the same, but its text can be searched, selected and copied. Recognition uses the English LSTM model (tessdata_best, integer-quantised) and adds a few seconds per page on a phone.
- The server's `Permissions-Policy` allows the camera for Foldr's own origin only (`camera=(self)`). The camera stops as soon as the camera view closes.


### How the GIF maker works

- The chosen video plays in a preview with the crop box and captions drawn on a canvas over it. A second, hidden copy of the video is seeked to each frame's time and drawn, cropped and captioned, into a canvas at the output size; the same drawing code makes the preview, so what's shown is what's made ([tools/gif-maker.js](public/js/tools/gif-maker.js), [core/gif-maker.js](public/js/core/gif-maker.js)).
- Frames are encoded in a worker ([workers/gif-worker.js](public/js/workers/gif-worker.js)). GIFs use [gifenc](https://github.com/mattdesl/gifenc) with a 256-colour palette per frame; MP4s use WebCodecs' `VideoEncoder` (H.264) and Foldr's own MP4 writer ([core/mp4-mux.js](public/js/core/mp4-mux.js)), which writes the index before the data so the video starts playing straight away.
- Black bars are detected on three sampled frames. A frame that is entirely black usually means a screen recording of a streaming app that blocks recording, and the page says so.
- The size estimate encodes three sampled frames and scales by the frame count. **Small file** picks the sharpest step (size, frame rate, colours) expected to fit, gives up on an attempt as soon as it is clearly too big, and corrects its estimate before trying again (at most three attempts).
- Videos and results are `blob:` URLs, allowed by the CSP's `media-src 'self' blob:`. HEVC videos from iPhones only open in browsers that can play HEVC.

### How Video to Audio works

- The browser's own decoder (`OfflineAudioContext.decodeAudioData`) reads the soundtrack straight from the video file and resamples it to 44.1 kHz. Which audio formats open depends on the browser: AAC (most MP4 and MOV files) and Opus (WebM) work in current Chrome, Edge, Firefox and Safari ([tools/video-to-audio.js](public/js/tools/video-to-audio.js)).
- The samples are converted to 16-bit (and mixed to mono if chosen) on the page ([core/audio-extract.js](public/js/core/audio-extract.js)), then encoded in a worker ([workers/audio-worker.js](public/js/workers/audio-worker.js)): MP3s with [lamejs](https://github.com/shijinyu/lamejs), a JavaScript port of LAME (LGPL, shipped as a separate unmodified file and fetched the first time an MP3 is made), WAVs by Foldr's own writer.
- The whole soundtrack is held in memory while it's encoded (about 20 MB per minute), so videos over 30 minutes ask for confirmation and videos over 2 hours are refused.
- Only local files are accepted. Downloading from YouTube or other sites would need a server that fetches the video, which Foldr deliberately doesn't have, and is against YouTube's terms of service.

### How To Markdown works

- Office documents and EPUBs are ZIP archives of XML. Foldr reads them with its own ZIP reader ([core/unzip.js](public/js/core/unzip.js)), which inflates entries with the browser's `DecompressionStream` and stops any entry that grows past its declared size, and its own forgiving XML/HTML parser ([core/markup.js](public/js/core/markup.js)), since workers have no `DOMParser`. The converters are in [core/markdown/](public/js/core/markdown/) and run in a worker ([workers/markdown-worker.js](public/js/workers/markdown-worker.js)), so a large spreadsheet or book doesn't freeze the page.
- PDFs are read with PDF.js. A PDF has no paragraphs or headings, so they're inferred from the text's positions and sizes: runs are joined into lines by baseline, lines into paragraphs by the gaps between them, and lines set clearly larger than the body text become headings ([core/markdown/pdf.js](public/js/core/markdown/pdf.js)). Pages with no text (scans) are rendered and read with Tesseract when **Recognise text in images and scans** is on, up to 50 pages per document.
- The format is picked from the file's extension and checked against its first bytes, so a renamed file still goes to the right converter ([core/markdown/formats.js](public/js/core/markdown/formats.js)). [markdown-converter.js](public/js/markdown-converter.js) coordinates everything that needs the main thread: PDF.js, Tesseract, audio length (from a media element) and the files inside ZIPs, whose headings are shifted down under each file's name.
- Markdown for a photo can include where it was taken. When it does, the result says so before it's shared.
- YouTube links aren't supported: fetching a video's page or captions needs a server or a connection to another site, and Foldr has neither. Image captioning and speech transcription would need AI models of 40–250 MB each, so they aren't included; OCR and metadata are.

## Quick start

Requirements: Node.js 22.13 or newer, npm 10+.

```bash
npm install            # install pinned dependencies
npm start              # production mode on http://127.0.0.1:3000
npm run dev            # development mode (service worker re-stamped on every request)
```

Configuration (environment variables):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Listening port |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to test from a phone on your network |
| `NODE_ENV` | — | `development` is the same as `--dev` |

Resource limits (file size, total pages, number of files) and the thumbnail memory budget are in [public/js/config.js](public/js/config.js).

### Tests

```bash
npm test               # unit + integration tests (Node's built-in runner)
npx playwright install chromium   # once, for browser tests
npm run test:browser   # end-to-end tests in headless Chromium (desktop + mobile emulation)
npm run test:all       # everything
```

See [tests/README.md](tests/README.md) for what each suite covers and a manual checklist.

### Deploying to Vercel

Foldr deploys to Vercel as a **static site**: all PDF work happens in the browser, so no server function is needed. Everything is configured in [vercel.json](vercel.json).

1. Push the repository to GitHub and choose **Add New → Project** in Vercel, then import it. No settings need changing: `vercel.json` sets the install command (`npm ci`), build command (`npm run build`) and output directory (`dist`).
2. Deploy. Vercel serves over HTTPS, which the service worker needs for offline use and installation.

Or deploy from the CLI with `npx vercel` (preview) or `npx vercel --prod`.

Notes:
- `vercel.json` sets `"framework": null` on purpose. Without it, Vercel detects `server.js` as an Express app and deploys it as a serverless function. The static deployment is faster and keeps the guarantee that no server code ever sees a request carrying a document.
- `vercel.json` sends the same CSP, security headers and cache policy as the Express server. A test (`tests/integration/server.test.js`) fails if the two drift apart.
- Each build stamps `sw.js` with a content hash of `public/`, so every deployment that changes a file triggers the in-app "new version available" prompt, and unchanged files keep the same hash.
- `npm run test:dist` builds `dist/` and runs the full browser suite against it, which is exactly what Vercel serves.
- `.vercelignore` keeps test fixtures out of the upload.

### Self-hosting with Express

The bundled Express server is the alternative to static hosting:

```bash
npm ci --omit=dev
npm start
```

Run it behind a TLS-terminating proxy: service workers (offline support and installation) require HTTPS on any origin other than `localhost`. Enable HSTS at the proxy. The server compresses responses with gzip.

To host the files on a static host instead (nginx, Netlify, GitHub Pages…), run `npm run build` and deploy `dist/`. The build stamps `sw.js` with a content hash, which the service worker uses to version its cache. Serving `public/` directly from a static host would leave the placeholder in place and break updates. Configure the host to send the security headers listed under [Server security](#server-security).

Other scripts: `npm run size` (asset sizes), `npm run vendor` (re-copy pinned libraries into `public/vendor/`), `npm run fixtures` (regenerate test PDFs), `npm run icons` (regenerate PNG icons).

## Architecture

```
Main thread (UI)                          PDF worker (module Worker)
──────────────────                        ──────────────────────────
app.js / router.js  (hash routes)         workers/pdf-worker.js
tools/*.js          (one view per tool)     ├─ operations/common.js   load, inspect, prune, verify
file-manager.js     (selection+validation)  ├─ operations/merge.js
export-manager.js   (Blobs, downloads, ZIP) ├─ operations/split.js
pdf-renderer.js ── PDF.js (previews only)   ├─ operations/organize.js  (Organize + Rotate)
ui/page-grid.js     (lazy thumbnails)       └─ operations/compress.js
core/*.js           (pure logic, unit-tested in Node)   all via pdf-lib
```

- **Two libraries, two jobs.** [PDF.js](https://mozilla.github.io/pdf.js/) 5.7.284 renders previews only (in its own worker). [pdf-lib](https://pdf-lib.js.org/) 1.17.1 does every modification, inside Foldr's PDF worker. Both are self-hosted in `public/vendor/<name>@<version>/`. Foldr ships the PDF.js *legacy* build: the modern build relies on very new built-ins (`Map.prototype.getOrInsertComputed`, `Math.sumPrecise`) that current Safari/iOS lack. The legacy build adds about 60 KB of polyfills.
- **Why a worker.** pdf-lib parses and saves synchronously in large chunks. On big files this would freeze the UI for seconds. In the worker the UI stays responsive (measured: zero main-thread tasks over 200 ms during a 146 MB merge). Terminating the worker is also the only reliable way to cancel pdf-lib mid-operation. Buffers are *transferred*, not copied.
- **Parsing once.** Each file is parsed once during validation, and the worker keeps that parsed document for Merge and Split. Organize, Rotate and Compress change a document in place, so they parse a fresh copy. If the worker is restarted after a cancel, files are re-registered automatically.
- **Pure core.** Page-range parsing, page order, rotation maths, filenames, validation and ZIP writing live in `public/js/core/`. They have no DOM or pdf-lib dependencies and are unit-tested directly.
- **State.** Each tool view owns its state. Page arrangements are immutable arrays kept in an undo history. An operation token ([state.js](public/js/state.js)) ensures that a cancelled or superseded operation can never overwrite a newer result.
- **Typography.** Foldr uses Inter (SIL OFL) as a variable font with weight and optical-size axes, self-hosted in `public/vendor/inter@5.3.0/`. Headings automatically get Inter's tighter Display design. The Latin subset (71 KB) is preloaded and precached; Latin Extended loads only for pages that need those characters. A metric-matched local fallback keeps text from shifting while the font loads.
- **No framework, no bundler.** Native ES modules, about 187 KB of app source (67 KB gzipped). Every file is precached, so no build step is needed.

### Notable PDF decisions

- **Rotation is applied exactly once.** Each page stores its original `/Rotate` (`baseRotation`, including values inherited from parent page-tree nodes) plus the user's change. Previews render at `base + change`, and export writes that value as the absolute `/Rotate`. Tests cover pages with existing and inherited rotation.
- **Organize and Rotate edit in place.** Pages are re-linked under a new flat page tree after copying inheritable attributes (Resources, MediaBox, CropBox, Rotate) onto each page. This keeps bookmarks, forms, attachments and metadata. Unreachable objects are then pruned, so deleted pages really leave the file.
- **Merge and Split copy pages** into new documents. Each source is copied with one `copyPages` call, so shared fonts and images are copied once. Descriptive metadata comes from the first (or source) document.
- **Every output is verified** before it is offered for download. Foldr re-parses it and checks the page count; Rotate also checks rotations and Compress also checks page sizes.

### Compression strategy

All three levels do real work. None of them "just re-saves" the file.

| Level | What happens |
| --- | --- |
| Lossless | Removes unreachable objects, merges byte-identical streams (common after merging), Flate-compresses uncompressed streams (except XMP metadata) and writes object streams. |
| Balanced | Lossless, plus re-encodes **JPEG** images at quality 0.80 and downsamples any image above about 150 ppi for the largest page it appears on. |
| Smaller file | Lossless, plus re-encodes JPEG **and** large lossless 8-bit RGB/grey images as JPEG at quality 0.60, about 100 ppi. Shows an explicit quality warning. |

An image is only replaced if the new encoding is at least 10% smaller. Images whose structure can't be re-encoded safely are left untouched: colour-key masks, `/Decode` arrays, image masks, CMYK/indexed/Lab colour, 16-bit samples and `/Matte` soft masks. The result screen shows the original size, new size, absolute and percentage change, and what was changed. If the file did not shrink, it says so ("This file couldn't be made smaller") and labels the button "Download anyway".

Measured on the test fixtures: a text PDF with uncompressed streams went from 92 KB to 7.5 KB losslessly; a PDF with a duplicated image went from 988 KB to 495 KB losslessly; an image-heavy 6.1 MB PDF shrank 32% with Balanced. An already-compact 1,006-byte file came out at 1,015 bytes and is reported as "couldn’	 be made smaller".

## Privacy model

- PDFs are read from the local file picker or drag and drop as `File` objects. They are processed in the page and its workers and saved as `Blob` downloads (`blob:` URLs, revoked once the result is discarded).
- The server is a static file server. It has **no upload endpoints and no body parsers**, and it answers every method other than GET/HEAD with `405`. A test checks this.
- No analytics, telemetry, ads, third-party scripts, font services or CDNs. The Inter typeface is self-hosted. The CSP is `connect-src 'self'` and all assets, including the font, are same-origin. The browser tests fail if any request leaves the origin or uses a method other than GET/HEAD while documents are processed.
- Nothing is persisted. The client never uses `localStorage`, IndexedDB or cookies (Tesseract.js is started with `cacheMethod: 'none'`, which keeps its model out of IndexedDB), and a test checks the client source for this. The service worker caches only versioned app files; a test confirms no PDFs or `blob:` URLs end up in Cache Storage.
- Filenames are treated as untrusted. They are shown only via `textContent` (a test uses an HTML-injection filename) and sanitised before they become download names. They never appear in URLs or logs.
- Logs contain error names and codes only, never document contents or names.

## PWA and offline

- `manifest.webmanifest` includes name, icons (192/512 and a maskable icon), theme colour, `standalone` display, scope and start URL, plus shortcuts.
- **Service worker** ([public/sw.js](public/sw.js)):
  - **Atomic, versioned app shell.** All app files, both PDF libraries and the image decoders (about 1.31 MB gzipped) are precached into a cache named after a content hash of `public/`. A new version installs side by side; the old one keeps serving its own files until the user clicks **Reload** in the update notice. Old caches are then deleted. This prevents mixing new JavaScript with old libraries.
  - **Navigation.** App navigations are answered from the cached shell, so it is always consistent and works offline. Other URLs go to the network and fall back to `offline.html`.
  - **Static assets.** Same-origin assets are cache-first. Optional PDF.js data (CJK CMaps, standard-font substitutes, about 2.6 MB) is cached the first time it is used.
  - **Never cached:** user files and outputs, non-GET requests, cross-origin requests.
- The **first visit needs a network connection** to download the app. After that, startup, navigation, file selection, every operation and downloads all work offline. This is verified by a browser test.

## Server security

Express 5 with Helmet 8, using an explicit policy:

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self';
  img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self';
  manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none';
  frame-ancestors 'none'; frame-src 'none'
```

`'wasm-unsafe-eval'` lets PDF.js compile its bundled image decoders (JPEG 2000, JBIG2) and colour-management WASM. It does not allow `eval`. PDF.js runs with `isEvalSupported: false`. There are no inline scripts or styles.

Other headers: `nosniff`, `no-referrer`, COOP/CORP `same-origin`, `X-Frame-Options`, and a restrictive `Permissions-Policy`. There is no CORS, no `X-Powered-By`, no directory listings and no dotfiles, and production errors are generic. Cache policy: versioned `vendor/*@*/` files are `immutable` for one year; HTML, JS, CSS and `sw.js` use `no-cache` (revalidated with ETags).

## Measured results

### Asset sizes (`npm run size`)

| | Raw | Gzip |
| --- | ---: | ---: |
| Foldr JavaScript (36 files) | 187 KB | 67 KB |
| CSS (6 files) | 36 KB | 8 KB |
| Inter font (Latin, variable) | 71 KB | 71 KB |
| pdf-lib | 511 KB | 201 KB |
| PDF.js (library, worker, 3 WASM decoders) | 2,177 KB | 948 KB |
| **Total first visit (precached)** | **3.0 MB** | **1.31 MB** |
| Needed to render the home screen (including the font) | | 132 KB |

The PDF.js worker (1.26 MB raw) is by far the largest dependency. PDF libraries load lazily when first needed.

The text recogniser (Tesseract.js 7, about 4.5 MB gzipped: a 1.5 MB WebAssembly core, picked for the browser's SIMD support, and the 3 MB English model) isn't precached or counted above either. It loads the first time a scan is made searchable, and the service worker then caches it for offline use.

The HEIC decoder (libheif 1.23.5, WebAssembly, 2.1 MB) isn't precached or counted above. Only Safari decodes HEIC natively, so the image workers ([workers/heif-decoder.js](public/js/workers/heif-decoder.js)) load it the first time a HEIC photo fails to decode, and the service worker then caches it for offline use.

### Performance (headless Chromium, Apple Silicon)

| Scenario | Result |
| --- | --- |
| Organize, 1,000-page PDF | Grid and first thumbnails in 0.67 s; JS heap 4 MB on the main thread. Only visible thumbnails render. |
| Scroll the 1,000-page grid to the end | Canvases stay within the pixel budget (167 alive, not 1,000); heap 8 MB; 0 long tasks over 200 ms |
| Rotate all 1,000 pages, export and verify | 1.0 s |
| Merge 24 × 6.1 MB (146 MB, 72 pages) and verify | 0.23 s; 0 main-thread long tasks over 200 ms |

Phones and low-memory devices will be slower. Files are held in memory while processed, so very large jobs show a confirmation first (see `LIMITS`).

## Known limitations

- **Encrypted PDFs aren't supported**, including owner-password-only "permissions" encryption. pdf-lib can't decrypt, so these files are rejected with an explanation.
- **Merge and Split** carry pages, their content, annotations and links. They do **not** carry bookmarks, interactive form definitions (field appearances remain visible but may not be editable), attachments, tagged-PDF structure or document JavaScript. Foldr shows a notice when a source file has bookmarks, forms or attachments.
- **Digital signatures** are invalidated by any change, and Foldr warns about this. Organize/Rotate keep bookmarks, but bookmarks that point at deleted pages stop working.
- **Compression** cannot subset fonts, optimise content streams, or re-encode CMYK, JPEG 2000, JBIG2, indexed or 16-bit images. The ppi target uses the largest page that shows an image, not its exact placement, so some images stay larger than necessary (a deliberately conservative choice). Greyscale images become RGB JPEGs, which have identical channels. Lossy modes need `OffscreenCanvas` in workers (Chrome 69+, Firefox 105+, Safari 16.4+); otherwise only Lossless is offered.
- pdf-lib is lenient with damaged files. A truncated file may load with missing content; Foldr warns when the end-of-file marker is missing, and output verification catches structural failures.
- The browser holds whole files in memory. Hard limits: 1.5 GB per file, 2 GB / 20,000 pages per job, and a confirmation above 200 MB / 2,000 pages.
- Previews use PDF.js, which may render rare files differently from other viewers. XFA forms aren't rendered.
- Drag-and-drop on touch screens starts from the grip handle (so scrolling still works); toolbar buttons and keyboard shortcuts are alternatives. Multi-page drag isn't supported: select pages and use the move buttons instead.
- On iOS Safari, blob downloads may open in the built-in viewer rather than saving directly, depending on the iOS version.
- Sign & Fill can't fill XFA-only forms (made for Adobe's apps), though items can still be placed on their pages. Form fields can only hold text the PDF standard font covers (Latin-1 and Windows-1252), so other writing is refused there and drawn as a picture when added with Text. Signatures aren't certificate-based digital signatures.
- Text recognition is English only. Other Latin-script text is often recognised, but accents may be lost. Tesseract needs a straight, reasonably sharp page; handwriting is rarely recognised. A searchable scan made offline needs the recogniser to have been downloaded once before.
- Automated browser tests run in Chromium only. Firefox and Safari are covered by the manual checklist.

## Future improvements

- Firefox and WebKit Playwright projects in CI.
- Insert pages from another PDF in Organize; split by bookmarks; reorder pages in Merge.
- Password-protected PDFs (would need a client-side decryption library).
- Font subsetting and lossless image recompression (re-deflating images with poor Flate settings).
- Streaming saves through the File System Access API for multi-gigabyte jobs.
- Localisation.

## License

MIT. See [LICENSE](LICENSE). pdf-lib (MIT), PDF.js (Apache-2.0), Tesseract.js and its core (Apache-2.0), the English Tesseract model (Apache-2.0), libheif (LGPL-3.0) and Inter (SIL Open Font License 1.1) are distributed with their own licenses in `public/vendor/`. libheif is shipped unmodified, as a separate file built by [libheif-js](https://github.com/catdad-experiments/libheif-js); its source is available there. It includes an HEVC decoder (libde265); HEVC is patent-encumbered, so check the licensing position before distributing Foldr commercially.
