import { pluralize } from '../core/format.js';
import { h, replaceChildren, uid } from '../ui/dom.js';
import { announce } from '../ui/notifications.js';
import { searchTools } from '../core/tool-search.js';
import { icon } from '../ui/icons.js';
import { createDropZone, PDF_ACCEPT } from '../ui/drop-zone.js';
import { IMAGE_ACCEPT } from '../core/image-compress.js';
import { VIDEO_ACCEPT, isVideoFile } from '../core/gif-maker.js';
import { DOCUMENT_ACCEPT } from '../core/markdown/formats.js';
import { TOOLS, TOOL_GROUPS, groupOf, toolIcon } from './tool-shell.js';

// The tab shown when coming back to the home screen, kept in memory only.
let lastTab = 'popular';

const TABS = [{ id: 'popular', title: 'Popular' }, ...TOOL_GROUPS];
const toolsIn = (tab) => TOOLS.filter((tool) => (tab === 'popular' ? tool.popular : groupOf(tool) === tab));

function toolCard(tool, { onClick } = {}) {
  return h('a', {
    class: `tool-card${{ images: ' tool-card--image', audio: ' tool-card--audio', convert: ' tool-card--convert' }[groupOf(tool)] ?? ''}`,
    href: `#/${tool.id}`,
    onClick,
  },
  toolIcon(tool),
  h('span', { class: 'tool-card__title', text: tool.title }),
  h('span', { class: 'tool-card__desc', text: tool.summary }));
}

/**
 * Home: a search box and tabs of tools, plus a drop zone. Files dropped
 * here are handed to whichever tool the user then picks (via `handOff`),
 * never stored.
 */
export function mount({ container, handOff }) {
  let pending = [];
  let tab = lastTab;
  const chooser = h('section', { class: 'panel stack', 'aria-live': 'polite', hidden: true });
  const heading = h('h1', { tabIndex: -1, text: 'Everything you need for PDFs and images' });

  const dropZone = createDropZone({
    multiple: true,
    accept: `${PDF_ACCEPT},${IMAGE_ACCEPT},${VIDEO_ACCEPT},${DOCUMENT_ACCEPT}`,
    title: 'Drop a file to see what you can do with it',
    hint: 'PDFs, images, videos and documents',
    buttonLabel: 'Select files',
    onFiles: (files) => {
      pending = files;
      renderChooser();
    },
  });

  // ---- Search ----
  const searchId = uid('tool-search');
  const search = h('input', {
    id: searchId,
    class: 'input home-search__input',
    type: 'search',
    placeholder: 'Search, e.g. “sign” or “jpg”',
    autocomplete: 'off',
    enterKeyHint: 'go',
  });
  search.setAttribute('spellcheck', 'false');
  const searchBox = h('div', { class: 'home-search', role: 'search' },
    h('label', { class: 'visually-hidden', for: searchId, text: 'Search tools' }),
    h('span', { class: 'home-search__icon', 'aria-hidden': 'true' }, icon('search')),
    search);
  let announceTimer = null;
  search.addEventListener('input', () => {
    renderTools();
    clearTimeout(announceTimer);
    const query = search.value.trim();
    if (query) announceTimer = setTimeout(() => announce(resultsText(searchTools(TOOLS, query).length, query)), 600);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && search.value) {
      event.preventDefault();
      clearSearch();
    } else if (event.key === 'Enter') {
      // Enter opens the best match.
      const [first] = searchTools(TOOLS, search.value);
      if (first) {
        event.preventDefault();
        location.hash = `#/${first.id}`;
      }
    }
  });
  function clearSearch() {
    search.value = '';
    renderTools();
    search.focus();
  }
  const resultsText = (count, query) => (count
    ? `${pluralize(count, 'tool')} for “${query}”`
    : `No tools found for “${query}”`);

  // ---- Tabs ----
  const tabButtons = TABS.map((item) => {
    const button = h('button', { type: 'button', class: 'home-tab', role: 'tab', id: `tab-${item.id}`, 'aria-controls': 'home-tools-panel', text: item.title });
    button.addEventListener('click', () => selectTab(item.id));
    return button;
  });
  const tabList = h('div', { class: 'home-tabs', role: 'tablist', 'aria-label': 'Tool categories' }, tabButtons);
  tabList.addEventListener('keydown', (event) => {
    const index = TABS.findIndex((item) => item.id === tab);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: TABS.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const target = TABS[(next + TABS.length) % TABS.length];
    selectTab(target.id);
    tabButtons[TABS.indexOf(target)].focus();
  });
  function selectTab(id) {
    tab = id;
    lastTab = id;
    renderTools();
  }

  const panel = h('div', { class: 'stack', id: 'home-tools-panel' });
  const toolsSection = h('section', { class: 'home-tools', 'aria-label': 'Tools' }, searchBox, tabList, panel);

  // While files are waiting, the chooser replaces the tools: its cards hand
  // the files over, whereas these are plain links that open a tool without them.
  function renderTools() {
    const query = search.value.trim();
    tabList.hidden = Boolean(query);
    tabButtons.forEach((button, index) => {
      const selected = TABS[index].id === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    if (query) {
      const found = searchTools(TOOLS, query);
      panel.removeAttribute('role');
      panel.removeAttribute('aria-labelledby');
      replaceChildren(panel,
        h('div', { class: 'cluster home-results' },
          h('p', { class: 'muted', text: resultsText(found.length, query) }),
          h('button', { type: 'button', class: 'btn btn--ghost', onClick: clearSearch }, icon('close'), 'Clear search')),
        found.length
          ? h('div', { class: 'tool-grid' }, found.map((tool) => toolCard(tool)))
          : h('p', { class: 'muted small', text: 'Try another word, like “merge”, “photo” or “video”, or clear the search to browse every tool.' }));
      return;
    }
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', `tab-${tab}`);
    replaceChildren(panel, h('div', { class: 'tool-grid' }, toolsIn(tab).map((tool) => toolCard(tool))));
  }

  function renderChooser() {
    chooser.hidden = pending.length === 0;
    toolsSection.hidden = pending.length > 0;
    dropZone.setCompact(pending.length > 0);
    if (!pending.length) return;
    const many = pending.length > 1;
    // Offer only the tools that accept these files: photos go to Scan and
    // the image tools, videos to the GIF Maker and Video to Audio, PDFs to the
    // PDF tools, and To Markdown takes them all (and other documents).
    const photos = pending.every((file) => file.type.startsWith('image/'));
    const videos = !photos && pending.every(isVideoFile);
    const pdfs = !photos && !videos && pending.every((file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name));
    const input = photos ? 'images' : videos ? 'video' : pdfs ? 'pdf' : 'other';
    const tools = TOOLS.filter((tool) => (tool.input ?? 'pdf') === input || tool.input === 'any');
    const title = many ? `${pluralize(pending.length, 'file')} selected` : pending[0].name;
    // The dom.js helper skips false/null children (e.g. the multi-file note).
    replaceChildren(chooser,
      h('div', { class: 'cluster' },
        h('h2', { class: 'tool-section__title', tabIndex: -1, text: `What would you like to do with ${many ? 'these files' : 'this file'}?` }),
        h('button', { type: 'button', class: 'btn btn--ghost', onClick: () => { pending = []; renderChooser(); } }, icon('close'), 'Clear'),
      ),
      h('p', { class: 'muted small', text: title }),
      many && input === 'pdf' && h('p', { class: 'muted small', text: 'Only Merge and To Markdown work with several files at once. Other tools use the first file.' }),
      h('div', { class: 'tool-grid' }, tools.map((tool) => toolCard(tool, {
        onClick: () => handOff(pending),
      }))),
    );
    chooser.querySelector('h2').focus();
  }

  container.append(h('div', { class: 'home' },
    h('div', { class: 'home-intro' },
      heading,
      h('p', { text: 'Private tools for PDFs, photos and videos. Everything runs on your device, so nothing is uploaded.' }),
    ),
    toolsSection,
    dropZone.element,
    chooser,
  ));
  renderTools();

  return {
    focus: () => heading.focus({ preventScroll: true }),
    onFiles: (files) => {
      pending = files;
      renderChooser();
    },
    isDirty: () => false,
    unmount() {
      pending = [];
    },
  };
}
