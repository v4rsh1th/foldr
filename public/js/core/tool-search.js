// The home screen's tool search: plain words like "shrink", "jpg" or
// "signature" find the right tools, not just their names.

/** Lower case without accents, so "recognise" matches "Récognise". */
function fold(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

const words = (text) => fold(text).split(/[^a-z0-9]+/).filter(Boolean);

/**
 * The tools matching `query`, best first. Every word typed must start one of
 * a tool's words (title, summary or keywords; the longer description
 * mentions too much in passing), so "comp" finds
 * Compress PDF and Compress Images, and "compress img" only Compress Images
 * ("img" is matched as "image"). Tools whose title matches come first. An
 * empty query matches nothing.
 */
export function searchTools(tools, query) {
  const typed = words(query).map((word) => (word === 'img' ? 'image' : word));
  if (!typed.length) return [];
  const scored = [];
  tools.forEach((tool, index) => {
    const title = words(tool.title);
    const all = [...title, ...words(tool.summary), ...words(tool.keywords)];
    if (!typed.every((word) => all.some((candidate) => candidate.startsWith(word)))) return;
    const inTitle = typed.filter((word) => title.some((candidate) => candidate.startsWith(word))).length;
    scored.push({ tool, inTitle, index });
  });
  return scored.sort((a, b) => b.inTitle - a.inTitle || a.index - b.index).map(({ tool }) => tool);
}
