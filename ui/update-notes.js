// Turns a GitHub release's notes (Markdown) into what the update dialog lists: the changes
// grouped by kind, in plain words. Auto-generated notes look like
//   * feat(desktop): pin widgets to the Mac desktop by @someone in https://github.com/…/pull/195
// Handwritten paragraphs come through as text. The result is plain strings: the dialog puts
// them in the page as text, never as HTML.
const GROUPS = [
  ['feat', 'New'],
  ['fix', 'Fixed'],
  ['perf', 'Faster'],
  ['other', 'Other changes'],
];
const KINDS = new Set(['feat', 'fix', 'perf']);
// Changes a user never notices on their own: the version bump, tests, internal tidying.
const QUIET = /^(chore\(release\)|test|ci|build)(\(|!|:)/;

const plain = text => text
  .replace(/!\[[^\]]*\]\([^)]*\)/g, '')            // images
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')         // links keep their words
  .replace(/(\*\*|__|`)/g, '')
  .replace(/\s+by @[\w-]+ in https?:\/\/\S+$/, '')  // " by @author in <PR URL>"
  .replace(/\s+in https?:\/\/\S+$/, '')
  .replace(/\s*\(#\d+\)$/, '')
  .trim();

const sentence = text => text ? text[0].toUpperCase() + text.slice(1) : text;

export function parseNotes(markdown) {
  const buckets = new Map(GROUPS.map(([kind]) => [kind, []]));
  const paragraphs = [];
  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^#{1,6}\s/.test(line) || /^(\*\*)?Full Changelog/i.test(line) || /made their first contribution/i.test(line)) continue;
    const bullet = line.match(/^[*-]\s+(.*)$/);
    if (!bullet) { const text = plain(line); if (text) paragraphs.push(text); continue; }
    const text = plain(bullet[1]);
    if (!text || QUIET.test(text)) continue;
    const typed = text.match(/^(\w+)(?:\([^)]*\))?!?:\s*(.+)$/);
    const kind = typed && KINDS.has(typed[1]) ? typed[1] : 'other';
    buckets.get(kind).push(sentence(typed ? typed[2] : text));
  }
  const groups = GROUPS.map(([kind, title]) => ({title, items: buckets.get(kind)})).filter(g => g.items.length);
  return {groups, paragraphs};
}

// "48 MB" for the download size; empty when GitHub didn't say.
export function downloadSize(bytes) {
  return Number.isFinite(bytes) && bytes > 0 ? `${Math.max(1, Math.round(bytes / 1_000_000))} MB` : '';
}

// "December 1, 2026" from GitHub's "2026-12-01"; empty for anything else.
export function releaseDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
  if (!m) return '';
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return date.toLocaleDateString('en-US', {year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'});
}
