import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {download, outputURL, writePreview, imageKind, MAX_IMAGE} from '../widgets/packages/comfy/collector/images.mjs';

// The comfy collector's previews off the Mac, where there is no /usr/bin/sips. The platform and
// the converter are injected, so these run the same on any system and never call the real sips.
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const webp = Buffer.from('RIFF\x10\0\0\0WEBPVP8 ', 'latin1');
const html = Buffer.from('<!doctype html><title>502 Bad Gateway</title>');
const folder = () => mkdtempSync(join(tmpdir(), 'comfy-previews-'));
const refuse = () => { throw Error('sips must not run off the Mac'); };
// A reply as ComfyUI's /view sends it (aiohttp web.Response with the image's content type).
const reply = (body, type, init = {}) => async () =>
  new Response(body, {status: 200, headers: {'content-type': type, 'content-length': String(body.length)}, ...init});

test('ComfyUI asks /view for a JPEG of the finished image', () => {
  const url = outputURL(new URL('http://worker.local:8188/'), {filename: 'ComfyUI_00012_.png', subfolder: 'run 1'});
  assert.equal(url.pathname, '/view');
  assert.equal(url.searchParams.get('preview'), 'jpeg;75');
  assert.equal(url.searchParams.get('type'), 'output');
  assert.equal(url.searchParams.get('filename'), 'ComfyUI_00012_.png');
  assert.equal(url.searchParams.get('subfolder'), 'run 1');
  assert.equal(outputURL(new URL('http://w/comfy/'), {filename: 'a.png'}).pathname, '/comfy/view');
});

for (const platform of ['linux', 'win32']) {
  test(`on ${platform} the latest output's JPEG is written as it came`, async () => {
    const dir = folder(), dest = join(dir, '0-0123456789abcdef0123.jpg');
    const bytes = await download('http://worker.local:8188/view', {fetch: reply(jpeg, 'image/jpeg')});
    assert.deepEqual([...bytes], [...jpeg]);
    assert.equal(await writePreview(bytes, dest, {platform, resize: 480, convert: refuse}), true);
    assert.deepEqual([...readFileSync(dest)], [...jpeg]);
    assert.deepEqual(readdirSync(dir), ['0-0123456789abcdef0123.jpg'], 'no temporary file is left');
  });

  test(`on ${platform} an output reply that is not a JPEG writes nothing`, async () => {
    const dir = folder(), dest = join(dir, '1-0123456789abcdef0123.jpg');
    for (const [body, type] of [[html, 'text/html'], [webp, 'image/webp'], [png, 'image/png']]) {
      const bytes = await download('http://w/view', {fetch: reply(body, type)});
      assert.equal(await writePreview(bytes, dest, {platform, resize: 480, convert: refuse}), false);
    }
    assert.deepEqual(readdirSync(dir), []);
  });

  test(`on ${platform} live sampler frames show in either format`, async () => {
    const dir = folder();
    for (const [i, bytes] of [jpeg, png].entries()) {
      const dest = join(dir, `live-${i}-0123456789abcdef.jpg`);
      assert.equal(await writePreview(bytes, dest, {platform, kinds: ['jpeg', 'png'], convert: refuse}), true);
      assert.deepEqual([...readFileSync(dest)], [...bytes]);
    }
    assert.equal(await writePreview(html, join(dir, 'live-0-ffffffffffffffff.jpg'), {platform, kinds: ['jpeg', 'png'], convert: refuse}), false);
    assert.deepEqual(readdirSync(dir).sort(), ['live-0-0123456789abcdef.jpg', 'live-1-0123456789abcdef.jpg']);
  });
}

test('on a Mac sips converts as before', async () => {
  const dir = folder(), calls = [];
  const convert = async args => { calls.push(args); writeFileSync(args.at(-1), 'converted'); };
  const out = join(dir, '0-0123456789abcdef0123.jpg'), tmp = out + '.' + process.pid + '.tmp';
  assert.equal(await writePreview(jpeg, out, {platform: 'darwin', resize: 480, convert}), true);
  assert.deepEqual(calls[0], ['-Z', '480', '-s', 'format', 'jpeg', tmp, '--out', tmp + '.jpg']);
  assert.equal(readFileSync(out, 'utf8'), 'converted');

  const live = join(dir, 'live-0-0123456789abcdef.jpg'), liveTmp = live + '.' + process.pid + '.tmp';
  assert.equal(await writePreview(png, live, {platform: 'darwin', kinds: ['jpeg', 'png'], convert}), true);
  assert.deepEqual(calls[1], ['-s', 'format', 'jpeg', liveTmp, '--out', liveTmp + '.jpg']);
  // A live JPEG frame needs no conversion.
  assert.equal(await writePreview(jpeg, join(dir, 'live-1-0123456789abcdef.jpg'), {platform: 'darwin', kinds: ['jpeg', 'png'], convert}), true);
  assert.equal(calls.length, 2);
  assert.deepEqual(readdirSync(dir).sort(), ['0-0123456789abcdef0123.jpg', 'live-0-0123456789abcdef.jpg', 'live-1-0123456789abcdef.jpg']);
});

test('on a Mac a failed sips falls back to the image as it came, or to nothing', async () => {
  const dir = folder(), fail = async () => { throw Error('sips: timed out'); };
  const dest = join(dir, '0-0123456789abcdef0123.jpg');
  assert.equal(await writePreview(jpeg, dest, {platform: 'darwin', resize: 480, convert: fail}), true);
  assert.deepEqual([...readFileSync(dest)], [...jpeg]);
  assert.equal(await writePreview(webp, join(dir, '1-0123456789abcdef0123.jpg'), {platform: 'darwin', resize: 480, convert: fail}), false);
  assert.deepEqual(readdirSync(dir), ['0-0123456789abcdef0123.jpg']);
});

test('a failed or oversized image request gives no image', async () => {
  const notFound = async () => new Response('Not found', {status: 404});
  assert.equal(await download('http://w/view', {fetch: notFound}), null);
  const declared = async () => new Response(jpeg, {headers: {'content-length': String(MAX_IMAGE + 1)}});
  assert.equal(await download('http://w/view', {fetch: declared}), null);
  // A body that runs past the cap without declaring its length.
  const endless = async () => new Response(new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array(1_000_000)); },
  }));
  assert.equal(await download('http://w/view', {fetch: endless}), null);
  const sent = [];
  await download('http://w/view', {headers: {Authorization: 'Bearer k'}, fetch: async (url, init) => { sent.push(init); return new Response(jpeg); }});
  assert.equal(sent[0].redirect, 'error');
  assert.deepEqual(sent[0].headers, {Authorization: 'Bearer k'});
});

test('preview images are recognised by their bytes', () => {
  assert.equal(imageKind(jpeg), 'jpeg');
  assert.equal(imageKind(png), 'png');
  for (const bytes of [webp, html, Buffer.alloc(0), Buffer.from([0xff, 0xd8])]) assert.equal(imageKind(bytes), null);
});

test('the comfy collector leaves sips and the platform to images.mjs', () => {
  const source = readFileSync(new URL('../widgets/packages/comfy/collector/capture.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /sips/);
  assert.match(source, /writePreview\(frame\.bytes,dest,\{platform,kinds:\['jpeg','png'\]\}\)/);
  assert.match(source, /writePreview\(bytes,dest,\{platform,resize:480\}\)/);
});
