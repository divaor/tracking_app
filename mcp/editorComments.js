// Comments on Tinta's synced notes, for the connector. Tinta (github.com/divaor/tracker-editor,
// 0.65) keeps a note's comments in its record in editor/index.json:
//   { id, from, to, quote, before, after, line, resolved, created, updated, notes, deleted? }
//   notes: [{ id, by: 'me' | 'model' | 'claude', who, at, edited?, text, deleted? }]
// and joins two copies comment by comment (its mergeComments: per comment the later `updated` wins
// its own fields, notes are joined by id). The functions down to placeComment are copied from
// Tinta's app/js/comments.js as they are: keep them in step. What follows them is the connector's.

export const MAX_COMMENTS = 300;
export const MAX_NOTES = 50;
export const MAX_NOTE = 4000;
export const MAX_QUOTE = 400;
export const CONTEXT = 32;
const AUTHORS = ['me', 'model', 'claude'];

const iso = (v, fallback) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : fallback);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
export const commentId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

/** A note as kept: its author one of AUTHORS, its text bounded; null when it is not one. */
export function cleanNote(n) {
  if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) return null;
  const at = iso(n.at, null);
  if (!at) return null;
  if (n.deleted) return { id: n.id.slice(0, 40), at, deleted: true, edited: iso(n.edited, at) };
  const text = str(n.text, MAX_NOTE).trim();
  if (!text) return null;
  const note = { id: n.id.slice(0, 40), by: AUTHORS.includes(n.by) ? n.by : 'me', who: str(n.who, 80), at, text };
  const edited = iso(n.edited, null);
  if (edited && edited > at) note.edited = edited;
  return note;
}

/** A comment as kept (a tombstone stays one); null when it is not one. */
export function cleanComment(c) {
  if (!c || typeof c !== 'object' || typeof c.id !== 'string' || !c.id) return null;
  const updated = iso(c.updated, null);
  if (!updated) return null;
  if (c.deleted) return { id: c.id.slice(0, 40), updated, deleted: true };
  const from = int(c.from);
  const comment = {
    id: c.id.slice(0, 40),
    from,
    to: Math.max(from, int(c.to)),
    quote: str(c.quote, MAX_QUOTE),
    before: str(c.before, CONTEXT),
    after: str(c.after, CONTEXT),
    line: Math.max(1, int(c.line) || 1),
    resolved: Boolean(c.resolved),
    created: iso(c.created, updated),
    updated,
    notes: (Array.isArray(c.notes) ? c.notes : []).map(cleanNote).filter(Boolean).slice(-MAX_NOTES),
  };
  return comment;
}

export const cleanComments = (list) => (Array.isArray(list) ? list.map(cleanComment).filter(Boolean).slice(-MAX_COMMENTS * 2) : []);
/** The comments that are there (not deleted), in the order of the text. */
export const liveComments = (list) => (list ?? []).filter((c) => c && !c.deleted && (c.notes ?? []).some((n) => !n.deleted)).sort((a, b) => a.from - b.from || a.created.localeCompare(b.created));
export const liveNotes = (c) => (c?.notes ?? []).filter((n) => !n.deleted);
export const openComments = (list) => liveComments(list).filter((c) => !c.resolved);

export function lineOf(text, pos) {
  let line = 1;
  const end = Math.min(pos, text.length);
  for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1)) line++;
  return line;
}

/** A comment's place recorded from `from`/`to` in `text`: its quote, a little around it, its line. */
export function anchorAt(text, from, to) {
  const src = String(text ?? '');
  const a = Math.max(0, Math.min(from, src.length));
  const b = Math.max(a, Math.min(to, src.length, a + MAX_QUOTE));
  return { from: a, to: b, quote: src.slice(a, b), before: src.slice(Math.max(0, a - CONTEXT), a), after: src.slice(b, b + CONTEXT), line: lineOf(src, a) };
}

/** A new comment on `from`..`to` of `text` (nothing selected: the line), its first note `note`. */
export function newComment(text, from, to, note, { by = 'me', who = '', now = new Date().toISOString(), id = commentId() } = {}) {
  const src = String(text ?? '');
  let a = from;
  let b = to;
  if (a === b) {
    // The line it is on (its words, not the spaces before them).
    a = src.lastIndexOf('\n', a - 1) + 1;
    const nl = src.indexOf('\n', a);
    b = nl === -1 ? src.length : nl;
    while (a < b && /\s/.test(src[a])) a++;
  }
  return cleanComment({ id, ...anchorAt(src, a, b), resolved: false, created: now, updated: now, notes: [{ id: `${id}n1`, by, who, at: now, text: note }] });
}

// Each change is later than the one before, even within a millisecond (mergeComments goes by it).
const touched = (c, now) => {
  const t = new Date(now).toISOString();
  return { ...c, updated: t > c.updated ? t : new Date(Date.parse(c.updated) + 1).toISOString() };
};

export function addNote(c, text, { by = 'me', who = '', now = new Date().toISOString() } = {}) {
  const note = cleanNote({ id: `${c.id}n${(c.notes?.length ?? 0) + 1}${Math.random().toString(36).slice(2, 5)}`, by, who, at: now, text });
  if (!note) return c;
  return touched({ ...c, notes: [...(c.notes ?? []), note].slice(-MAX_NOTES) }, now);
}
export const setResolved = (c, on, { now = new Date().toISOString() } = {}) => touched({ ...c, resolved: Boolean(on) }, now);

function sharedEnd(x, y) {
  let n = 0;
  while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n++;
  return n;
}
function sharedStart(x, y) {
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

/**
 * Where comment `c` is in `text` now: where it was when its quote is still there; else the place
 * of its quote that its context matches best (then the nearest one); else, the quote gone, where it
 * was (kept within the text) with `orphan: true`. Returns the comment with from/to/line (and the
 * quote's context again when it moved).
 */
export function placeComment(text, c) {
  if (!c || c.deleted) return c;
  const src = String(text ?? '');
  const { quote } = c;
  if (src.slice(c.from, c.to) === quote && (quote || src.slice(Math.max(0, c.from - c.before.length), c.from) === c.before)) {
    const { orphan, ...rest } = c;
    return { ...rest, line: lineOf(src, c.from) };
  }
  if (quote) {
    let best = null;
    let found = 0;
    for (let at = src.indexOf(quote); at !== -1 && found < 500; at = src.indexOf(quote, at + 1)) {
      found++;
      const score = sharedEnd(src.slice(Math.max(0, at - CONTEXT), at), c.before) + sharedStart(src.slice(at + quote.length, at + quote.length + CONTEXT), c.after);
      const distance = Math.abs(at - c.from);
      if (!best || score > best.score || (score === best.score && distance < best.distance)) best = { at, score, distance };
    }
    if (best) {
      const { orphan, ...rest } = c;
      return { ...rest, ...anchorAt(src, best.at, best.at + quote.length) };
    }
  }
  const from = Math.min(c.from, src.length);
  return { ...c, from, to: from, line: lineOf(src, from), orphan: true };
}

// ---- The connector's own -------------------------------------------------------------------------

export const CLAUDE_NOTE = { by: 'claude', who: 'Claude' };
export const MAX_SHOWN_COMMENTS = 50;
const SHOWN_NOTE_CHARS = 1500;

/** Where `quote` is in `text`: its first exact occurrence, else that of the quote without the spaces around it (Tinta's parseReview rule); null when it is not there. */
export function findQuote(text, quote) {
  const src = String(text ?? '');
  const exact = String(quote ?? '').replace(/\r\n?/g, '\n');
  let at = exact ? src.indexOf(exact) : -1;
  if (at !== -1) return { from: at, to: at + exact.length };
  const loose = exact.trim();
  at = loose ? src.indexOf(loose) : -1;
  return at === -1 ? null : { from: at, to: at + loose.length };
}

const shownNote = (n) => {
  const text = n.text.length > SHOWN_NOTE_CHARS ? `${n.text.slice(0, SHOWN_NOTE_CHARS - 1)}…` : n.text;
  return { by: n.by, who: n.who || (n.by === 'claude' ? 'Claude' : n.by === 'model' ? 'the model' : ''), at: n.at, text };
};

/** A comment as Claude sees it, placed in the text already (placeComment): its notes that are there. */
export function shownComment(placed) {
  const out = { id: placed.id, line: placed.line, quote: placed.quote, resolved: placed.resolved, notes: liveNotes(placed).map(shownNote) };
  if (placed.orphan) out.orphan = true;
  return out;
}

/**
 * The comments of a record for read_editor_file: those not resolved first, then the resolved ones,
 * each in the order of the text, at most MAX_SHOWN_COMMENTS and `budget` characters of JSON.
 * Returns { comments, left } (left: how many were not shown).
 */
export function commentsForRead(text, list, budget) {
  const placed = liveComments(cleanComments(list).map((c) => placeComment(text, c)));
  const ordered = [...placed.filter((c) => !c.resolved), ...placed.filter((c) => c.resolved)];
  const comments = [];
  let used = 0;
  for (const c of ordered) {
    if (comments.length >= MAX_SHOWN_COMMENTS) break;
    const shown = shownComment(c);
    const size = JSON.stringify(shown).length + 1;
    if (used + size > budget) break;
    comments.push(shown);
    used += size;
  }
  return { comments, left: ordered.length - comments.length };
}

/** How many comments of a record are open (there and not resolved). */
export const openCount = (list) => openComments(cleanComments(list)).length;
