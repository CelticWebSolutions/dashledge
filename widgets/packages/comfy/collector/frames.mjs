// ComfyUI's binary WebSocket frames, as `encode_bytes` in ComfyUI's server.py builds them:
// a big-endian uint32 event type, then the payload. Only sampler previews travel as binary;
// `progress`, `progress_state` and `executing` are JSON text.
//
//   1 PREVIEW_IMAGE                uint32 image type (1 JPEG, 2 PNG), then the image
//   4 PREVIEW_IMAGE_WITH_METADATA  uint32 metadata length, that much JSON
//                                  ({prompt_id, node_id, image_type: 'image/jpeg' | 'image/png', …}),
//                                  then the image
//
// Type 2 (UNENCODED_PREVIEW_IMAGE) is the server's internal name and is sent as type 1; type 3
// is text and anything else is ignored. A broadcast job (one queued without a client_id) always
// arrives as type 1, since the server checks the queuing client's feature flags.

export const MAX_FRAME = 8_000_000;
const MAX_METADATA = 65_536;
const JPEG = [0xff, 0xd8, 0xff];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const starts = (bytes, magic) => bytes.length > magic.length && magic.every((b, i) => bytes[i] === b);

function image(type, bytes, promptId) {
  if (type === 'jpeg' ? !starts(bytes, JPEG) : type === 'png' ? !starts(bytes, PNG) : true) return null;
  return {type, bytes, promptId: typeof promptId === 'string' && promptId ? promptId : null};
}

// A preview image from one binary frame, or null for anything else or anything malformed.
// `data` is the ArrayBuffer (or Buffer) a WebSocket with binaryType 'arraybuffer' delivers.
export function decodeFrame(data) {
  const b = Buffer.isBuffer(data) ? data : data instanceof ArrayBuffer ? Buffer.from(data) : null;
  if (!b || b.length < 8 || b.length > MAX_FRAME) return null;
  const event = b.readUInt32BE(0);
  if (event === 1) {
    const kind = b.readUInt32BE(4);
    return image(kind === 1 ? 'jpeg' : kind === 2 ? 'png' : null, b.subarray(8), null);
  }
  if (event === 4) {
    const length = b.readUInt32BE(4);
    if (length > MAX_METADATA || 8 + length >= b.length) return null;
    let meta;
    try { meta = JSON.parse(b.subarray(8, 8 + length).toString('utf8')); } catch { return null; }
    if (!meta || typeof meta !== 'object') return null;
    const type = meta.image_type === 'image/png' ? 'png' : meta.image_type === 'image/jpeg' ? 'jpeg' : null;
    return image(type, b.subarray(8 + length), meta.prompt_id);
  }
  return null;
}
