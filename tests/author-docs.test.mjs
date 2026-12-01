// The author guides are published twice: on GitHub, and on dashledge.com/docs, which the site
// (dgruhin-hrizn/dashledge-site) renders from each release's copy of these files. The site build
// stops on a broken anchor or on the maintainer's account name shown as text, so check both here,
// where a change to the guides is reviewed, instead of finding out when a release's site deploy fails.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const GUIDES = ['widgets/README.md', 'widgets/example/README.md'];

// The ids a Markdown file gives its headings on GitHub (and on the site), plus explicit ids.
function anchors(file) {
  const text = readFileSync(join(root, file), 'utf8').replace(/```[\s\S]*?```/g, '');
  const ids = new Set(), seen = new Map();
  for (const [, heading] of text.matchAll(/^#{1,6}\s+(.+?)\s*#*$/gm)) {
    const plain = heading.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[`*_]/g, '');
    const slug = plain.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');
    const n = seen.get(slug) || 0;
    seen.set(slug, n + 1);
    ids.add(n ? `${slug}-${n}` : slug);
  }
  for (const [, id] of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) ids.add(id);
  return ids;
}

function links(file) {
  const text = readFileSync(join(root, file), 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
}

for (const guide of GUIDES) {
  test(`${guide}: every relative link points at a file in the repository`, () => {
    for (const href of links(guide)) {
      if (/^([a-z]+:|#)/i.test(href)) continue;
      const path = normalize(join(dirname(guide), href.split('#')[0]));
      assert.ok(existsSync(join(root, path)), `${guide} links to ${href}, but ${path} doesn't exist`);
    }
  });

  test(`${guide}: every #anchor lands on a heading or an explicit id`, () => {
    for (const href of links(guide)) {
      if (/^[a-z]+:/i.test(href) || !href.includes('#')) continue;
      const [file, id] = href.split('#');
      const target = file ? normalize(join(dirname(guide), file)) : guide;
      if (!target.endsWith('.md')) continue;
      assert.ok(anchors(target).has(id), `${guide} links to ${href}, but ${target} has no heading or id "${id}"`);
    }
  });

  test(`${guide}: the maintainer's account name appears only inside links`, () => {
    const text = readFileSync(join(root, guide), 'utf8')
      .replace(/\]\([^)]*\)/g, ']')          // link targets
      .replace(/https?:\/\/\S+/g, '');       // bare URLs
    const line = text.split('\n').find(l => /hrizn/i.test(l));
    assert.equal(line, undefined, `${guide} shows the account name as text, which dashledge.com/docs won't publish: ${line}`);
  });
}
