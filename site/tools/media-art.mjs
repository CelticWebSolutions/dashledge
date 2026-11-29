// Draws the demo Emby server's invented viewer avatars (abstract discs, no faces).
// SVG sources go to src/edge/art/media/; the Emby view only shows art/<32 hex>.jpg next
// to its snapshot, so each is also rendered to a JPEG in src/edge/snapshots/emby/art/.
// Posters and backdrops are real titles from TheTVDB: see site/tools/fetch-tv.mjs.
// Needs rsvg-convert and ImageMagick. Run: node site/tools/media-art.mjs
import {mkdir, writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const svgDir = join(site, 'src/edge/art/media');
const jpgDir = join(site, 'src/edge/snapshots/emby/art');
export const artFile = name => createHash('sha256').update('media/' + name).digest('hex').slice(0, 32) + '.jpg';

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>\n`;

const avatars = {
  maren: ['#f6c56b', '#1f6f73'], theo: ['#3cf2b0', '#14204a'], priya: ['#ff7ad9', '#3a1550'],
  jonah: ['#f7c46c', '#7a3b1c'], noor: ['#9ed8e8', '#0e3b5c'], callum: ['#e8b9b0', '#6a3f63'],
};
const avatar = ([a, b]) => svg(96, 96, `<defs><radialGradient id="g" cx=".3" cy=".25" r=".9"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient></defs><rect width="96" height="96" fill="url(#g)"/><circle cx="62" cy="64" r="26" fill="${a}" opacity=".35"/><circle cx="34" cy="40" r="12" fill="#fff" opacity=".18"/>`);

await mkdir(svgDir, {recursive: true});
await mkdir(jpgDir, {recursive: true});
const map = {};
for (const [name, colors] of Object.entries(avatars)) {
  const id = 'avatar-' + name;
  await writeFile(join(svgDir, id + '.svg'), avatar(colors));
  const png = execFileSync('rsvg-convert', ['-w', '96', '-h', '96', join(svgDir, id + '.svg')]);
  const file = artFile(id);
  execFileSync('magick', ['png:-', '-strip', '-quality', '86', join(jpgDir, file)], {input: png});
  map[id] = 'art/' + file;
}
console.log(JSON.stringify(map, null, 2));
