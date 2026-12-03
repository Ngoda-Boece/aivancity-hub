/**
 * Notebook folders: a notebook may carry a `group` (e.g. « Clinic IA »), and
 * is then shown inside that folder (« Clinic IA › POLYMNIVOX (LSV) ») in
 * « Cours » and « Réviser ». Notebooks without a group stay at the top level.
 * Order is kept: a folder appears where its first notebook was.
 */
export function byGroup(decks) {
  const out = [];
  const folders = new Map();
  for (const d of decks) {
    if (!d.group) { out.push({ group: null, decks: [d] }); continue; }
    if (!folders.has(d.group)) { const f = { group: d.group, decks: [] }; folders.set(d.group, f); out.push(f); }
    folders.get(d.group).decks.push(d);
  }
  return out;
}

/** Full name of a notebook, folder included. */
export const deckLabel = d => (d.group ? `${d.group} › ${d.title}` : d.title);
