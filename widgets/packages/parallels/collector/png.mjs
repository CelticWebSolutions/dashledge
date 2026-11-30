// Where the picture is in a VM capture. Parallels captures a VM's window, and a guest that
// keeps its own aspect ratio (an Apple Virtualization macOS VM) sits in the middle of it
// with black bars around it. `contentBounds` finds the box outside those bars so
// shots.mjs can crop to it. Only what `prlctl capture` writes is read: 8-bit RGB or RGBA,
// not interlaced. Anything else answers null, and the capture is used uncropped.
import {inflateSync} from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 64e6;

// {width, height, channels, rows: Buffer[]} or null.
export function decodePng(data) {
  if (!Buffer.isBuffer(data) || data.length < 33 || !data.subarray(0, 8).equals(SIGNATURE)) return null;
  let offset = 8, header = null;
  const idat = [];
  while (offset + 8 <= data.length) {
    const length = data.readUInt32BE(offset), type = data.toString('latin1', offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) return null;
    if (type === 'IHDR') header = {width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12]};
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!header || header.depth !== 8 || header.interlace !== 0 || ![2, 6].includes(header.color)) return null;
  const {width, height} = header, channels = header.color === 6 ? 4 : 3;
  if (!width || !height || width * height > MAX_PIXELS) return null;
  let raw;
  try { raw = inflateSync(Buffer.concat(idat)); } catch { return null; }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const rows = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1), filter = raw[start], line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0, up = previous[i], corner = i >= channels ? previous[i - channels] : 0;
      if (filter === 1) line[i] = line[i] + left;
      else if (filter === 2) line[i] = line[i] + up;
      else if (filter === 3) line[i] = line[i] + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - corner, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - corner);
        line[i] = line[i] + (pa <= pb && pa <= pc ? left : pb <= pc ? up : corner);
      } else if (filter !== 0) return null;
    }
    rows.push(line);
    previous = line;
  }
  return {width, height, channels, rows};
}

// The smallest box holding every pixel brighter than `threshold` (0–255, any channel),
// as {x, y, width, height}, when the black border around it is worth a crop: at least
// `minBar` px on some side. Null otherwise (no bars, all dark, or unreadable).
export function contentBounds(data, {threshold = 10, minBar = 8} = {}) {
  const image = decodePng(data);
  if (!image) return null;
  const {width, height, channels, rows} = image;
  let top = height, bottom = -1, left = width, right = -1;
  for (let y = 0; y < height; y++) {
    const row = rows[y];
    for (let x = 0; x < width; x++) {
      const i = x * channels;
      if (row[i] > threshold || row[i + 1] > threshold || row[i + 2] > threshold) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  if (bottom < 0) return null;
  const box = {x: left, y: top, width: right - left + 1, height: bottom - top + 1};
  const trimmed = Math.max(box.x, box.y, width - right - 1, height - bottom - 1);
  return trimmed < minBar ? null : box;
}

// {width, height} from a PNG's header, or null.
export function pngSize(data) {
  if (!Buffer.isBuffer(data) || data.length < 24 || !data.subarray(0, 8).equals(SIGNATURE) || data.toString('latin1', 12, 16) !== 'IHDR') return null;
  return {width: data.readUInt32BE(16), height: data.readUInt32BE(20)};
}
