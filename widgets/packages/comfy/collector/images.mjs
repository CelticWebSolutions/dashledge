// The images the view loads from previews/*.jpg: live sampler frames and the latest output.
//
// On a Mac, sips makes them JPEG and shrinks an output to 480 px, as before. Other systems have no
// sips, so the server's own image is written as it came: ComfyUI's live frames are at most
// --preview-size (512 px), and /view with preview=jpeg returns the finished image as a JPEG. On a
// Mac a failed sips falls back to the same. The view and the manifest only take .jpg names; WebKit
// and Chromium decode an image by its bytes, so a PNG live frame under a .jpg name still shows.
import {writeFileSync, renameSync, unlinkSync, existsSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile);
export const MAX_IMAGE = 16_000_000;
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const starts = (bytes, magic) => bytes.length > magic.length && magic.every((b, i) => bytes[i] === b);

export const imageKind = bytes => starts(bytes, JPEG) ? 'jpeg' : starts(bytes, PNG) ? 'png' : null;
export const sips = args => run('/usr/bin/sips', args, {timeout: 5000});

// ComfyUI's /view address for an output image, asking for a JPEG of it.
export function outputURL(base, image) {
  const url = new URL('view', base);
  url.search = new URLSearchParams({filename: image.filename, subfolder: image.subfolder || '', type: 'output', preview: 'jpeg;75'});
  return url;
}

// The body of an image request, or null when it fails or runs past MAX_IMAGE bytes.
export async function download(url, {headers = {}, fetch = globalThis.fetch} = {}) {
  const response = await fetch(url, {headers, redirect: 'error', signal: AbortSignal.timeout(8000)});
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_IMAGE) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let size = 0;
  // Leaving the loop early cancels the rest of the body.
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_IMAGE) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Write one preview to `dest` through a temporary file, so the view never loads half an image.
// `platform` is process.platform: only 'darwin' converts with `convert` (sips), and then only a
// PNG or an image to `resize`. `kinds` are the formats written as they came. Returns whether
// `dest` was written; a bad image or a failed conversion returns false and never throws.
export async function writePreview(bytes, dest, {platform, kinds = ['jpeg'], resize, convert = sips} = {}) {
  if (!bytes?.length || bytes.length > MAX_IMAGE) return false;
  const kind = imageKind(bytes), mac = platform === 'darwin';
  if (!mac && !kinds.includes(kind)) return false;
  const tmp = dest + '.' + process.pid + '.tmp', out = tmp + '.jpg';
  try {
    writeFileSync(tmp, bytes, {mode: 0o600});
    if (mac && (kind !== 'jpeg' || resize)) {
      try {
        await convert([...(resize ? ['-Z', String(resize)] : []), '-s', 'format', 'jpeg', tmp, '--out', out]);
        renameSync(out, dest);
        return true;
      } catch { /* Use the image as it came, when it is one the view takes. */ }
    }
    if (!kinds.includes(kind)) return false;
    renameSync(tmp, dest);
    return true;
  } catch {
    return false;
  } finally {
    for (const f of [tmp, out]) if (existsSync(f)) try { unlinkSync(f); } catch {}
  }
}
