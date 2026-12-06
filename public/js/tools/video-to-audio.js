// Video to Audio: pulls the soundtrack out of a video and saves it as an MP3
// or WAV. The browser decodes the audio (Web Audio's decodeAudioData, which
// reads the sound from MP4, MOV and WebM files), and a worker encodes it.
// Nothing leaves the device.

import { AUDIO, LIMITS } from '../config.js';
import { PdfWorkerClient, CancelledError } from '../worker-client.js';
import { createExportManager } from '../export-manager.js';
import { sanitizeFilename } from '../core/filenames.js';
import { formatBytes } from '../core/format.js';
import { VIDEO_ACCEPT, isVideoFile } from '../core/gif-maker.js';
import {
  AUDIO_FORMATS, MP3_QUALITIES, CHANNEL_MODES, formatById, toPcm16, isSilent, estimateBytes, audioFileName, formatDuration,
} from '../core/audio-extract.js';
import { h, uid } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createDropZone } from '../ui/drop-zone.js';
import { createResultPanel } from '../ui/result-panel.js';
import { confirmDialog } from '../ui/dialogs.js';
import { announce, toast } from '../ui/notifications.js';
import { createToolHeader, createStatusArea, createActionBar, alertBox, toolById } from './tool-shell.js';

const PROBE_TIMEOUT_MS = 8000;

class AudioToolError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The video's length from its metadata, or NaN when the file doesn't say (or can't be played). */
function probeDuration(url) {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    const done = (value) => {
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      resolve(value);
    };
    const timer = setTimeout(() => done(NaN), PROBE_TIMEOUT_MS);
    video.addEventListener('loadedmetadata', () => done(video.duration), { once: true });
    video.addEventListener('error', () => done(NaN), { once: true });
    video.src = url;
  });
}

async function decodeSoundtrack(buffer) {
  // The context's rate is the rate decodeAudioData resamples to.
  const context = new OfflineAudioContext(1, 1, AUDIO.sampleRate);
  try {
    return await context.decodeAudioData(buffer);
  } catch (error) {
    if (/memory|allocation/i.test(error?.message ?? '')) {
      throw new AudioToolError('memory', 'Your browser ran out of memory reading this video. Close other tabs, or try a shorter video.');
    }
    throw new AudioToolError('no-audio', 'No sound could be found in this video. It may have no soundtrack, or its audio is in a format this browser can’t read (try another browser, such as Chrome or Safari).');
  }
}

export function mount({ container, initialFiles = [] }) {
  const tool = toolById('video-to-audio');
  const header = createToolHeader(tool);
  const worker = new PdfWorkerClient(new URL('../workers/audio-worker.js', import.meta.url), { name: 'foldr-audio' });

  // Decoding happens on the main thread and can't be interrupted, so
  // cancelling sets a flag that's checked as soon as it finishes.
  let cancelled = false;
  const client = { cancel() { cancelled = true; worker.cancel(); } };

  let video = null; // { file, url, name, size, duration }
  let format = 'mp3';
  let quality = '192';
  let channelMode = 'stereo';
  let exportManager = null;
  let hasResult = false;
  let downloaded = true;
  let loadToken = 0;

  const dropZone = createDropZone({
    multiple: false,
    accept: VIDEO_ACCEPT,
    title: 'Choose a video',
    hint: 'or drag and drop it here. MP4, MOV and WebM.',
    buttonLabel: 'Select video',
    onFiles: (list) => onFiles(list),
  });
  const listSlot = h('div');

  const formatName = uid('audio-format');
  const formatGroup = h('fieldset', { class: 'choice-group' },
    h('legend', { text: 'Audio format' }),
    AUDIO_FORMATS.map((option) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: formatName, value: option.id, checked: option.id === format }),
      h('span', { class: 'choice__title', text: option.title }),
      h('span', { class: 'choice__desc', text: option.description }),
    )),
  );
  formatGroup.addEventListener('change', (event) => {
    format = event.target.value;
    render();
  });
  const select = (label, options, value, onChange) => {
    const id = uid('audio-select');
    const element = h('select', { id, class: 'input', onChange: (event) => { onChange(event.target.value); render(); } },
      options.map((option) => h('option', { value: option.id, text: option.label, selected: option.id === value })));
    return { element, field: h('div', { class: 'field' }, h('label', { class: 'field__label', for: id, text: label }), element) };
  };
  const qualitySelect = select('Quality', MP3_QUALITIES, quality, (value) => { quality = value; });
  const channelSelect = select('Channels', CHANNEL_MODES, channelMode, (value) => { channelMode = value; });
  const options = h('section', { class: 'panel stack', 'aria-label': 'Audio options' },
    formatGroup,
    h('div', { class: 'option-fields' }, qualitySelect.field, channelSelect.field),
  );

  const actionBar = createActionBar({ label: 'Extract audio', icon: 'music', onClick: runExtract });
  const status = createStatusArea({ client, onBusyChange: render });
  const inputSection = h('section', { class: 'tool-section' }, dropZone.element, listSlot, options, actionBar.element);
  container.append(h('div', { class: 'tool' }, header.element, inputSection, status.element));

  // ---- Choosing a video ----------------------------------------------------------------

  function onFiles(list) {
    if (status.busy) return;
    const files = [...list];
    const file = files.find(isVideoFile);
    if (!file) {
      toast('Choose a video file, such as an MP4, MOV or WebM.', { type: 'error' });
      return;
    }
    if (file.size > LIMITS.maxFileBytes) {
      toast(`This video is ${formatBytes(file.size)}. Foldr can read videos up to ${formatBytes(LIMITS.maxFileBytes)}.`, { type: 'error' });
      return;
    }
    if (files.length > 1) toast('Video to Audio uses one video at a time, so only the first one was opened.', { type: 'info' });
    if (hasResult) backToOptions();
    loadVideo(file);
  }

  async function loadVideo(file) {
    const token = ++loadToken;
    unloadVideo();
    const url = URL.createObjectURL(file);
    video = { file, url, name: file.name || 'video', size: file.size, duration: NaN };
    render();
    const duration = await probeDuration(url);
    if (token !== loadToken) return;
    video.duration = duration;
    if (duration > AUDIO.maxSeconds) {
      toast(`This video is ${formatDuration(duration)} long. Foldr can take the sound from videos up to ${formatDuration(AUDIO.maxSeconds)} long.`, { type: 'error' });
      unloadVideo();
    }
    render();
    if (video) announce(`Opened ${video.name}${Number.isFinite(duration) ? `, ${formatDuration(duration)} long` : ''}`);
  }

  function unloadVideo() {
    if (video) URL.revokeObjectURL(video.url);
    video = null;
  }

  function renderVideo(disabled) {
    if (!video) return '';
    const nameId = uid('audio-name');
    const meta = [formatBytes(video.size), Number.isFinite(video.duration) && formatDuration(video.duration)].filter(Boolean);
    return h('ol', { class: 'file-list', 'aria-label': 'Selected video' },
      h('li', { class: 'file-item' },
        h('span', { class: 'file-item__thumb file-item__thumb--icon', 'aria-hidden': 'true' }, icon('film')),
        h('div', { class: 'file-item__body' },
          h('p', { class: 'file-item__name', id: nameId, title: video.name, text: video.name }),
          h('p', { class: 'file-item__meta' }, h('span', { text: meta.join(' · ') })),
        ),
        h('div', { class: 'file-item__actions' },
          h('button', {
            type: 'button', class: 'icon-btn icon-btn--danger', 'aria-label': 'Remove video', title: 'Remove', 'aria-describedby': nameId, disabled,
            onClick: () => { loadToken += 1; unloadVideo(); render(); },
          }, icon('trash')),
        ),
      ));
  }

  function settings() {
    const chosen = formatById(format);
    const channels = CHANNEL_MODES.find((mode) => mode.id === channelMode)?.channels ?? 2;
    const kbps = MP3_QUALITIES.find((option) => option.id === quality)?.kbps ?? 192;
    return { format: chosen, channels, kbps };
  }

  function render() {
    const busy = status.busy;
    dropZone.setCompact(Boolean(video));
    dropZone.setDisabled(busy);
    listSlot.replaceChildren(renderVideo(busy));
    options.hidden = !video;
    qualitySelect.field.hidden = format !== 'mp3';
    formatGroup.disabled = busy;
    qualitySelect.element.disabled = busy;
    channelSelect.element.disabled = busy;
    actionBar.element.hidden = !video;
    const { format: chosen, channels, kbps } = settings();
    const estimate = video && estimateBytes({ duration: video.duration, format: chosen.id, kbps, channels });
    actionBar.update({
      enabled: Boolean(video) && !busy,
      text: video ? `${chosen.title}${estimate ? ` · about ${formatBytes(estimate)}` : ''}` : '',
      buttonLabel: `Extract ${chosen.title}`,
    });
  }

  // ---- Extracting ------------------------------------------------------------------------

  async function runExtract() {
    if (!video || status.busy) return;
    if (video.duration > AUDIO.warnSeconds) {
      const proceed = await confirmDialog({
        title: 'This is a long video',
        message: `Taking the sound from a ${formatDuration(video.duration)} video needs a lot of memory and may take a few minutes. On a phone, it may not work.`,
        confirmLabel: 'Extract anyway',
      });
      if (!proceed) return;
    }
    const source = video;
    const { format: chosen, channels, kbps } = settings();
    cancelled = false;
    const checkCancelled = () => { if (cancelled) throw new CancelledError(); };

    await status.run({
      phases: ['load', 'process', 'write', 'download'],
      task: async (onProgress) => {
        onProgress({ phase: 'load', label: 'Reading the video' });
        const buffer = await source.file.arrayBuffer();
        checkCancelled();
        onProgress({ phase: 'process', label: 'Finding the sound' });
        const decoded = await decodeSoundtrack(buffer);
        checkCancelled();
        if (decoded.duration > AUDIO.maxSeconds) {
          throw new AudioToolError('too-long', `This video is ${formatDuration(decoded.duration)} long. Foldr can take the sound from videos up to ${formatDuration(AUDIO.maxSeconds)} long.`);
        }
        const inputs = Array.from({ length: Math.min(2, decoded.numberOfChannels) }, (_, index) => decoded.getChannelData(index));
        const pcm = toPcm16(inputs, { mono: channels === 1 });
        checkCancelled();
        onProgress({ phase: 'write', label: `Making the ${chosen.title}` });
        const { blob } = await worker.request('encode', {
          channels: pcm.channels, sampleRate: decoded.sampleRate, format: chosen.id, kbps,
        }, {
          transfer: pcm.channels.map((channel) => channel.buffer),
          onProgress: ({ done, total }) => onProgress({ phase: 'write', label: `Making the ${chosen.title}`, done, total }),
        });
        return { blob, duration: decoded.duration, silent: isSilent(pcm.peak), channels: pcm.channels.length };
      },
      onSuccess: (result) => showResult(source, chosen, kbps, result),
    });
  }

  function showResult(source, chosen, kbps, { blob, duration, silent, channels }) {
    exportManager?.dispose();
    exportManager = createExportManager();
    const name = sanitizeFilename(audioFileName(source.name, chosen.extension), { extension: chosen.extension, fallback: 'audio' });
    const details = [
      formatDuration(duration),
      chosen.id === 'mp3' ? `${kbps} kbps` : '16-bit, 44.1 kHz',
      channels === 1 ? 'mono' : 'stereo',
    ].join(' · ');
    const output = exportManager.createOutput({ blob, name, extension: chosen.extension, extra: { meta: `${details} · ${formatBytes(blob.size)}` } });

    const playerUrl = URL.createObjectURL(blob);
    const player = h('audio', { class: 'audio-player', controls: true, preload: 'metadata', src: playerUrl, 'aria-label': 'The extracted audio' });

    const content = h('div', { class: 'stack' },
      player,
      silent && alertBox({
        tone: 'warning',
        title: 'This soundtrack is silent',
        message: 'The video has a soundtrack, but there’s nothing to hear in it. Screen recordings often have no sound unless audio recording was turned on.',
      }),
    );

    const backButton = h('button', { type: 'button', class: 'btn btn--ghost', onClick: backToOptions }, icon('back'), 'Change settings');
    const title = `Your ${chosen.title} is ready`;
    const panel = createResultPanel({
      title,
      subtitle: details,
      outputs: [output],
      exportManager,
      tone: silent ? 'warning' : 'success',
      content,
      share: true,
      onStartOver: startOver,
      startOverLabel: 'Choose another video',
      onDownloaded: () => { downloaded = true; },
    });
    panel.element.lastElementChild.prepend(backButton);
    hasResult = true;
    downloaded = false;
    inputSection.hidden = true;
    status.show(panel.element);
    panel.focus();
    announce(title);
  }

  function disposeResult() {
    exportManager?.dispose();
    exportManager = null;
    status.element.querySelectorAll('audio').forEach((element) => {
      URL.revokeObjectURL(element.src);
      element.removeAttribute('src');
    });
  }

  function backToOptions() {
    disposeResult();
    hasResult = false;
    downloaded = true;
    status.clear();
    inputSection.hidden = false;
    render();
  }

  function startOver() {
    backToOptions();
    loadToken += 1;
    unloadVideo();
    render();
  }

  render();
  if (initialFiles.length) onFiles(initialFiles);

  return {
    focus: header.focus,
    onFiles,
    isDirty: () => status.busy || (hasResult && !downloaded),
    unmount() {
      client.cancel();
      disposeResult();
      loadToken += 1;
      unloadVideo();
    },
  };
}
