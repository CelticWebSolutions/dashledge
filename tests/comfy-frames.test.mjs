import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeFrame, MAX_FRAME} from '../widgets/packages/comfy/collector/frames.mjs';

// Frames built as ComfyUI 0.45's server.py builds them: encode_bytes packs the event as a
// big-endian uint32; send_image adds a uint32 image type; send_image_with_metadata adds a uint32
// metadata length and the JSON.
const u32 = n => {const b = Buffer.alloc(4); b.writeUInt32BE(n); return b;};
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const legacy = (kind, image) => Buffer.concat([u32(1), u32(kind), image]);
const withMetadata = (meta, image) => {
  const json = Buffer.from(JSON.stringify(meta));
  return Buffer.concat([u32(4), u32(json.length), json, image]);
};
const arrayBuffer = b => b.buffer.slice(b.byteOffset, b.byteOffset + b.length);

test('ComfyUI preview frames decode in both wire formats', () => {
  const a = decodeFrame(arrayBuffer(legacy(1, jpeg)));
  assert.equal(a.type, 'jpeg'); assert.equal(a.promptId, null); assert.deepEqual([...a.bytes], [...jpeg]);
  assert.equal(decodeFrame(legacy(2, png)).type, 'png');
  const b = decodeFrame(arrayBuffer(withMetadata({node_id: '8', prompt_id: 'abc-123', display_node_id: '8', parent_node_id: null, real_node_id: '8', image_type: 'image/jpeg'}, jpeg)));
  assert.equal(b.type, 'jpeg'); assert.equal(b.promptId, 'abc-123'); assert.deepEqual([...b.bytes], [...jpeg]);
  assert.equal(decodeFrame(withMetadata({prompt_id: 'p', image_type: 'image/png'}, png)).type, 'png');
});

test('ComfyUI frames that are not a well-formed preview are dropped', () => {
  const none = [
    'text', new Uint8Array(4), Buffer.alloc(7),
    Buffer.concat([u32(3), Buffer.from('hello')]),           // TEXT
    Buffer.concat([u32(9), u32(1), jpeg]),                    // unknown event
    legacy(3, jpeg),                                          // unknown image type
    legacy(1, png), legacy(2, jpeg),                          // type and bytes disagree
    legacy(1, Buffer.from('<svg/>')),                         // not an image at all
    Buffer.concat([u32(4), u32(500), Buffer.from('{}'), jpeg]),   // metadata runs past the frame
    Buffer.concat([u32(4), u32(3), Buffer.from('{x}'), jpeg]),    // metadata isn't JSON
    withMetadata({prompt_id: 'p', image_type: 'image/gif'}, jpeg),
    withMetadata({prompt_id: 'p', image_type: 'image/jpeg'}, Buffer.alloc(0)),
    Buffer.concat([legacy(1, jpeg), Buffer.alloc(MAX_FRAME)]),    // over the size cap
  ];
  for (const [i, frame] of none.entries()) assert.equal(decodeFrame(frame), null, 'frame ' + i);
  assert.equal(decodeFrame(withMetadata({prompt_id: 7, image_type: 'image/jpeg'}, jpeg)).promptId, null);
});
