// Screenshots of running VMs: `prlctl capture` writes a full-size PNG, `sips` trims any black border and
// turns it into a JPEG of at most SHOT_WIDTH px under `shots/`, the only image output the manifest declares
// (`shots/*.jpg`). Each capture gets a new name so the view's <img> reloads; the old file
// is deleted. A VM whose capture keeps failing is left alone for five minutes.
import {mkdir, readFile, rm, rename} from 'node:fs/promises';
import {join} from 'node:path';
import {isUuid, run} from './prlctl.mjs';
import {contentBounds, pngSize} from './png.mjs';

const SIPS = '/usr/bin/sips';
// Wide enough to stay sharp in Featured and the full page on a 2560-px Edge.
export const SHOT_WIDTH = 1280;
const FAILURES_BEFORE_PAUSE = 3, PAUSE_MS = 5 * 60 * 1000;

export function createShots({directory, prlctl, exec = (bin, args, options) => run(bin, args, options), now = Date.now,
  remove = path => rm(path, {force: true}), move = rename, makeDir = path => mkdir(path, {recursive: true}), read = readFile}) {
  const folder = join(directory, 'shots');
  const latest = new Map(), failures = new Map();
  let serial = 0;

  async function capture(uuid) {
    if (!isUuid(uuid)) return null;
    const failed = failures.get(uuid);
    if (failed && failed.count >= FAILURES_BEFORE_PAUSE && now() - failed.at < PAUSE_MS) return latest.get(uuid)?.name ?? null;
    await makeDir(folder);
    const png = join(folder, uuid + '.png'), name = `${uuid}-${++serial}.jpg`, jpeg = join(folder, name + '.tmp');
    try {
      await exec(prlctl, ['capture', uuid, '--file', png], {timeout: 10000});
      // Trim the black bars Parallels puts around a guest that keeps its own aspect ratio.
      const data = await read(png).catch(() => null);
      const box = contentBounds(data);
      let source = png, size = pngSize(data);
      if (box) {
        source = join(folder, uuid + '.crop.png');
        size = box;
        await exec(SIPS, ['--cropOffset', String(box.y), String(box.x), '-c', String(box.height), String(box.width), png, '--out', source], {timeout: 10000});
      }
      // Shrink to SHOT_WIDTH at most; never enlarge (`-Z` scales up too).
      const longest = size ? Math.min(SHOT_WIDTH, Math.max(size.width, size.height)) : SHOT_WIDTH;
      await exec(SIPS, ['-s', 'format', 'jpeg', '-s', 'formatOptions', '70', '-Z', String(longest), source, '--out', jpeg], {timeout: 10000});
      await move(jpeg, join(folder, name));
      const old = latest.get(uuid);
      latest.set(uuid, {name, at: now()});
      failures.delete(uuid);
      if (old) await remove(join(folder, old.name));
      return name;
    } catch {
      failures.set(uuid, {count: (failed?.count || 0) + 1, at: now()});
      await remove(jpeg);
      return latest.get(uuid)?.name ?? null;
    } finally {
      await remove(png);
      await remove(join(folder, uuid + '.crop.png'));
    }
  }

  // Drop the screenshots of VMs that stopped running or are gone.
  async function prune(keep) {
    for (const [uuid, shot] of latest) {
      if (keep.has(uuid)) continue;
      latest.delete(uuid);
      await remove(join(folder, shot.name));
    }
  }

  // The view's path for a VM's latest screenshot, and when it was taken.
  const shotFor = uuid => latest.has(uuid) ? {src: 'shots/' + latest.get(uuid).name, at: latest.get(uuid).at} : null;

  return {capture, prune, shotFor};
}
