// Register the bundled packages the way the app does, reading widget.json from disk.
import {readdir, readFile} from 'node:fs/promises';
import {registerPackages} from '../../ui/packages.js';

const root = new URL('../../widgets/packages/', import.meta.url);
const list = [];
for (const entry of await readdir(root, {withFileTypes: true})) {
  if (!entry.isDirectory() || entry.name.startsWith('_')) continue;
  // Like the app's `read_root`, a folder without a manifest isn't a package (yet).
  const raw = await readFile(new URL(entry.name + '/widget.json', root), 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (raw === null) continue;
  const manifest = JSON.parse(raw);
  list.push({...manifest, origin: 'bundled', tier: 'collector'});
}
registerPackages(list);
export const bundledPackages = list;
