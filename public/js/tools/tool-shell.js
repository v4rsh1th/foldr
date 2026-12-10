// Shared scaffolding for tool views: the page header and a status area that
// runs one operation at a time with progress, cancellation and errors.

import { createOperationTracker } from '../state.js';
import { h } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { createProgress } from '../ui/progress.js';
import { announce } from '../ui/notifications.js';

// `summary` is the one line on the home screen's card; `description` is the
// fuller line under the tool's own heading. `keywords` are extra words the
// home screen's search matches, for people who don't know the tool's name.
// `popular` tools make up the home screen's first tab.
export const TOOLS = [
  { id: 'merge', title: 'Merge PDFs', icon: 'merge', summary: 'Combine several PDFs into one.', description: 'Combine several PDFs into one, in the order you choose.', multiple: true, popular: true, keywords: 'combine join append together add attach' },
  { id: 'compress', title: 'Compress PDF', icon: 'compress', summary: 'Make a PDF smaller.', description: 'Reduce file size with lossless or image-based options.', popular: true, keywords: 'shrink reduce smaller size optimise optimize email' },
  { id: 'sign-fill', title: 'Sign & Fill PDF', icon: 'pen', summary: 'Fill in forms and add your signature.', description: 'Fill in forms and add your signature, initials, text, dates and checkmarks.', popular: true, keywords: 'signature sign form fill initials date checkmark tick write type text annotate' },
  { id: 'scan', title: 'Scan Document', icon: 'scan', summary: 'Photograph pages and turn them into a PDF.', description: 'Photograph pages and turn them into a crisp, clean PDF.', input: 'images', group: 'pdf', popular: true, keywords: 'camera photo paper receipt scanner page' },
  { id: 'split', title: 'Split PDF', icon: 'split', summary: 'Pull out pages or cut a PDF into several.', description: 'Extract pages, split every page, or split by ranges.', keywords: 'extract separate pages cut range divide' },
  { id: 'organize', title: 'Organize PDF', icon: 'organize', summary: 'Rotate, reorder and delete pages.', description: 'Rotate, reorder and delete pages visually.', keywords: 'rotate turn reorder order rearrange sort move delete remove pages flip sideways upside' },
  { id: 'ocr-pdf', title: 'Make PDF Searchable', icon: 'search', summary: 'Turn scanned pages into text you can search.', description: 'Recognise the text in scanned pages so you can search, select and copy it.', keywords: 'ocr text recognise recognize scanned searchable copy select' },
  { id: 'images-to-pdf', title: 'Images to PDF', icon: 'fileImage', summary: 'Turn photos and pictures into a PDF.', description: 'Turn JPG, PNG, HEIC and other pictures into a PDF, one per page.', input: 'images', group: 'convert', multiple: true, popular: true, keywords: 'jpg jpeg png heic webp photo picture convert' },
  { id: 'pdf-to-images', title: 'PDF to Images', icon: 'images', summary: 'Save PDF pages as JPG or PNG pictures.', description: 'Save the pages of a PDF as JPG or PNG pictures.', group: 'convert', keywords: 'jpg jpeg png picture photo export convert' },
  { id: 'to-markdown', title: 'To Markdown', icon: 'markdown', summary: 'Turn documents into Markdown text.', description: 'Turn PDFs, Word, PowerPoint, Excel, EPUB, web pages, data files, photos and audio into Markdown.', input: 'any', group: 'convert', multiple: true, keywords: 'markdown md text word docx powerpoint pptx excel xlsx epub html csv json extract convert' },
  { id: 'compress-images', title: 'Compress Images', icon: 'image', summary: 'Shrink, resize or convert photos.', description: 'Shrink photos and images, resize them or convert them to JPEG or WebP.', input: 'images', popular: true, keywords: 'shrink resize smaller size jpg jpeg webp png heic convert photo picture' },
  { id: 'remove-metadata', title: 'Remove Metadata', icon: 'eraser', summary: 'Strip location and hidden details from photos.', description: 'Strip EXIF, GPS location and other hidden details from photos without changing a pixel.', input: 'images', keywords: 'exif gps location privacy strip clean hidden data photo' },
  { id: 'gif-maker', title: 'GIF Maker', icon: 'film', summary: 'Turn a moment from a video into a GIF.', description: 'Turn a moment from a video into a GIF, with meme captions, to send to friends.', input: 'video', group: 'audio', keywords: 'gif video meme animation clip caption mp4 webm' },
  { id: 'video-to-audio', title: 'Video to Audio', icon: 'music', summary: 'Save a video’s sound as MP3 or WAV.', description: 'Save the sound from a video as an MP3 or WAV file.', input: 'video', group: 'audio', keywords: 'mp3 wav sound music song audio extract video' },
];

// The home screen's tabs, by what people want to do. That's separate from
// `input`, the files a tool accepts: Scan Document takes photos but makes a
// PDF, so it's with the PDF tools.
export const TOOL_GROUPS = [
  { id: 'pdf', title: 'PDF' },
  { id: 'images', title: 'Images' },
  { id: 'audio', title: 'Video & audio' },
  { id: 'convert', title: 'Convert' },
];

export const groupOf = (tool) => tool.group ?? (tool.input === 'images' ? 'images' : 'pdf');

/** Icon tile for a tool, tinted by its group. */
export function toolIcon(tool) {
  const tint = { images: ' tool-card__icon--image', audio: ' tool-card__icon--audio', convert: ' tool-card__icon--convert' }[groupOf(tool)] ?? '';
  return h('span', { class: `tool-card__icon${tint}`, 'aria-hidden': 'true' }, icon(tool.icon));
}

export function toolById(id) {
  return TOOLS.find((tool) => tool.id === id);
}

export function createToolHeader(tool) {
  const heading = h('h1', { tabIndex: -1 }, toolIcon(tool), tool.title);
  const element = h('header', { class: 'tool-header' },
    h('a', { class: 'back-link', href: '#/' }, icon('back'), 'All tools'),
    heading,
    h('p', { text: tool.description }),
  );
  return { element, focus: () => heading.focus({ preventScroll: true }) };
}

export function alertBox({ tone = 'info', title, message, actions = [] }) {
  const icons = { info: 'info', success: 'success', warning: 'warning', error: 'error' };
  return h('div', { class: `alert alert--${tone}`, role: tone === 'error' ? 'alert' : 'status' },
    icon(icons[tone]),
    h('div', { class: 'alert__body' },
      title && h('p', { class: 'alert__title', text: title }),
      message && h('p', { text: message }),
      actions.length > 0 && h('div', { class: 'alert__actions' }, actions),
    ),
  );
}

function describeError(error) {
  if (error?.code === 'cancelled') return null;
  if (error?.code && error.message) return error.message;
  console.error('Foldr: unexpected error:', error?.name, error?.message);
  return 'Something went wrong. Your files are unchanged; please try again.';
}

/**
 * The area below a tool's controls that shows progress, results and errors.
 * `onBusyChange(busy)` lets the tool disable its controls while running.
 */
export function createStatusArea({ client, onBusyChange = () => {} }) {
  const element = h('div', { class: 'stack', 'aria-live': 'off' });
  const tracker = createOperationTracker();
  let busy = false;

  function setBusy(value) {
    busy = value;
    onBusyChange(value);
  }

  return {
    element,
    get busy() { return busy; },

    /**
     * Runs `task(onProgress)`. On success calls `onSuccess(result)`; failures
     * show an error with a Retry button that re-runs with the same inputs.
     */
    async run({ phases, task, onSuccess, retryLabel = 'Try again' }) {
      if (busy) return;
      const token = tracker.begin();
      const progress = createProgress({
        phases,
        onCancel: () => {
          progress.setCancelling();
          client.cancel();
        },
      });
      element.replaceChildren(progress.element);
      setBusy(true);
      progress.element.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      try {
        const result = await task((info) => {
          if (tracker.isCurrent(token)) progress.update(info);
        });
        if (!tracker.isCurrent(token)) return;
        progress.update({ phase: 'download', label: 'Preparing download' });
        setBusy(false);
        element.replaceChildren();
        await onSuccess(result);
      } catch (error) {
        if (!tracker.isCurrent(token)) return;
        setBusy(false);
        if (error?.code === 'cancelled') {
          element.replaceChildren(alertBox({ tone: 'info', title: 'Cancelled', message: 'Nothing was changed. Your files are still selected.' }));
          announce('Operation cancelled');
          return;
        }
        const message = describeError(error);
        const retry = h('button', { type: 'button', class: 'btn btn--secondary', text: retryLabel });
        retry.addEventListener('click', () => this.run({ phases, task, onSuccess, retryLabel }));
        element.replaceChildren(alertBox({ tone: 'error', title: 'That didn’t work', message, actions: [retry] }));
        announce(`Error: ${message}`);
      } finally {
        if (tracker.isCurrent(token) && busy) setBusy(false);
      }
    },

    show(...nodes) {
      tracker.invalidate();
      element.replaceChildren(...nodes);
    },

    clear() {
      tracker.invalidate();
      element.replaceChildren();
      if (busy) setBusy(false);
    },
  };
}

/** Summary line + primary action, sticky at the bottom on small screens. */
export function createActionBar({ label, onClick, icon: iconName }) {
  const summary = h('p', { class: 'action-bar__summary', 'aria-live': 'polite' });
  const button = h('button', { type: 'button', class: 'btn btn--primary btn--large', onClick }, iconName && icon(iconName), h('span', { text: label }));
  const element = h('div', { class: 'action-bar' }, summary, h('div', { class: 'action-bar__buttons' }, button));
  return {
    element,
    button,
    update({ enabled, text, buttonLabel }) {
      button.disabled = !enabled;
      if (text !== undefined) summary.textContent = text;
      if (buttonLabel) button.lastChild.textContent = buttonLabel;
    },
  };
}
