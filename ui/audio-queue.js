// The book-level arithmetic of Dashledge's audio player, with no DOM, so tests run it in
// Node. A book is a list of tracks, each {start, duration} in seconds from the book's
// start; chapters are {start, end, title}.

// Which track holds `position`, and how far into it.
export function locate(tracks, position) {
  if (!tracks.length) return null;
  let index = 0;
  for (let i = 0; i < tracks.length; i++) if (tracks[i].start <= position) index = i;
  const t = tracks[index];
  return {index, offset: Math.min(Math.max(0, position - t.start), Math.max(0, t.duration))};
}

export const total = tracks => tracks.reduce((sum, t) => Math.max(sum, t.start + t.duration), 0);

// Where a skip lands: inside the book.
export const clampPosition = (tracks, position) => Math.min(Math.max(0, Number(position) || 0), total(tracks));

export const RATES = [0.5, 3];
export const cleanRate = rate => Math.min(RATES[1], Math.max(RATES[0], Number.isFinite(rate) ? rate : 1));

// The chapter holding `position`, by index, or -1.
export function chapterAt(chapters, position) {
  for (let i = chapters.length - 1; i >= 0; i--) if (chapters[i].start <= position) return i;
  return -1;
}

// Previous or next chapter, as players do it: "previous" more than 3 seconds into a
// chapter goes back to its start; at its start, to the one before.
export function chapterStep(chapters, position, direction) {
  if (!chapters.length) return null;
  const i = chapterAt(chapters, position);
  if (direction > 0) return i + 1 < chapters.length ? chapters[i + 1].start : null;
  if (i >= 0 && position - chapters[i].start > 3) return chapters[i].start;
  return i > 0 ? chapters[i - 1].start : 0;
}
