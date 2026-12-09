// Central configuration. Library versions here must match public/vendor/.
export const APP_VERSION = '1.0.0';

export const PDFJS_VERSION = '5.7.284';
export const PDF_LIB_VERSION = '1.17.1';
export const LIBHEIF_VERSION = '1.23.5';
export const TESSERACT_VERSION = '7.0.0';
export const TESSERACT_CORE_VERSION = '7.0.0';
export const TESSERACT_ENG_VERSION = '1.0.0';
export const GIFENC_VERSION = '1.0.3';
export const LAMEJS_VERSION = '1.2.7';

const MB = 1024 * 1024;

// Resource safeguards. "warn" limits ask the user to confirm before
// continuing; "max" limits refuse the file because processing it in a browser
// tab is very likely to exhaust memory. Nothing is ever silently truncated.
export const LIMITS = Object.freeze({
  warnFileBytes: 200 * MB,
  maxFileBytes: 1536 * MB,
  warnTotalBytes: 400 * MB,
  maxTotalBytes: 2048 * MB,
  warnTotalPages: 2000,
  maxTotalPages: 20000,
  maxFiles: 200,
});

// Thumbnail rendering budget: the grid keeps at most this many rendered
// pixels alive and releases canvases that are far off-screen first.
export const THUMBNAILS = Object.freeze({
  cssWidth: 150,
  maxDevicePixelRatio: 2,
  pixelBudget: 18_000_000,
  concurrency: 2,
  rootMargin: '600px 0px',
});

// Document scanning. Photos are kept as captured; pages are rendered from
// them only when the PDF is made, at the chosen resolution.
export const SCAN = Object.freeze({
  maxPages: 100,
  // Working copy used for previews and the crop editor.
  proxySide: 1600,
  previewSide: 480,
  detectSide: 480,
  liveDetectSide: 320,
  liveDetectIntervalMs: 220,
  quality: {
    high: { ppi: 300, jpegQuality: 0.86 },
    standard: { ppi: 200, jpegQuality: 0.8 },
  },
});

// GIF maker. Clips are short on purpose: every frame of a GIF is a full
// picture, so a 10-second GIF is already several megabytes.
export const GIF = Object.freeze({
  maxClipSeconds: 10,
  minClipSeconds: 0.2,
  defaultClipSeconds: 3,
  // Frames sampled to estimate the output size while settings change.
  estimateSamples: 3,
  estimateDelayMs: 450,
  // Re-encodes allowed to get a GIF under the chosen size limit.
  maxFitAttempts: 3,
});

// Video to Audio. The whole soundtrack is decoded in memory before it's
// encoded (about 20 MB per minute of stereo), so very long videos are refused
// rather than left to crash the tab, and long ones get a warning.
export const AUDIO = Object.freeze({
  sampleRate: 44_100,
  maxSeconds: 2 * 60 * 60,
  warnSeconds: 30 * 60,
  // Below about -60 dB: nothing you'd hear.
  silencePeak: 0.001,
  // Samples per MP3 encoder call (a multiple of the 1152-sample MP3 frame).
  mp3ChunkFrames: 1152 * 64,
});

// Make PDF Searchable. Scanned pages are drawn at 300 ppi for text
// recognition (what Tesseract reads best), with the longest side capped so
// a poster-sized page doesn't take minutes.
export const OCR_PDF = Object.freeze({
  ppi: 300,
  maxSide: 3600,
});

// To Markdown. ZIPs are converted file by file, one folder level of nested
// ZIPs deep. Text recognition renders scanned PDF pages at about 200 ppi,
// and is capped per document because each page takes a few seconds.
export const MARKDOWN = Object.freeze({
  maxZipEntries: 500,
  maxZipDepth: 2,
  maxUnzippedBytes: 1024 * MB,
  maxOcrPages: 50,
  ocrPageSide: 2200,
  probeTimeoutMs: 5000,
});
