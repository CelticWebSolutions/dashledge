import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, verify} from 'node:crypto';
import {mkdtempSync, readFileSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {signFolder} from '../scripts/sign-update.mjs';

const workflow = readFileSync(new URL('../.github/workflows/packages.yml', import.meta.url), 'utf8');

function folder(files) {
  const dir = mkdtempSync(join(tmpdir(), 'sign-update-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

test('each checksum file gets a signature of its exact bytes', () => {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const line = 'ab'.repeat(32) + '  Dashledge-v1.2.3-linux-x64.AppImage\n';
  const dir = folder({'Dashledge-v1.2.3-linux-x64.AppImage': 'app', 'Dashledge-v1.2.3-linux-x64.AppImage.sha256': line});
  const signed = signFolder(dir, privateKey.export({type: 'pkcs8', format: 'pem'}));
  assert.deepEqual(signed, ['Dashledge-v1.2.3-linux-x64.AppImage.sha256']);
  assert.ok(!existsSync(join(dir, 'Dashledge-v1.2.3-linux-x64.AppImage.sig')), 'only checksum files are signed');
  const signature = Buffer.from(readFileSync(join(dir, 'Dashledge-v1.2.3-linux-x64.AppImage.sha256.sig'), 'utf8').trim(), 'base64');
  assert.equal(signature.length, 64);
  assert.ok(verify(null, Buffer.from(line), publicKey, signature));
  assert.ok(!verify(null, Buffer.from(line.replace('1.2.3', '1.2.4')), publicKey, signature));
});

test('signing refuses a missing key, another kind of key, or nothing to sign', () => {
  const dir = folder({'a.sha256': 'x'});
  assert.throws(() => signFolder(dir, ''), /UPDATE_SIGNING_KEY/);
  const rsa = generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({type: 'pkcs8', format: 'pem'});
  assert.throws(() => signFolder(dir, rsa), /Ed25519/);
  const ed = generateKeyPairSync('ed25519').privateKey.export({type: 'pkcs8', format: 'pem'});
  assert.throws(() => signFolder(folder({'a.zip': 'x'}), ed), /No \.sha256/);
});

test('the public key built into the app is a raw Ed25519 key', () => {
  const key = Buffer.from(readFileSync(new URL('../src-tauri/update-key.pub', import.meta.url), 'utf8').trim(), 'base64');
  assert.equal(key.length, 32);
});

test('only the release attach job sees the signing key, and it signs before it uploads', () => {
  assert.equal(workflow.match(/secrets\.UPDATE_SIGNING_KEY/g)?.length, 1);
  const publish = workflow.slice(workflow.indexOf('\n  publish:'), workflow.indexOf('\n  winget:'));
  assert.match(publish, /if: github\.event_name == 'release'/);
  assert.match(publish, /\n    environment: update-signing\n/);
  assert.match(publish, /UPDATE_SIGNING_KEY: \$\{\{ secrets\.UPDATE_SIGNING_KEY \}\}/);
  const checksum = publish.indexOf('sha256sum "$file" > "$file.sha256"');
  const sign = publish.indexOf('scripts/sign-update.mjs" .');
  const upload = publish.indexOf('gh release upload');
  assert.ok(checksum > 0 && checksum < sign && sign < upload);
  assert.match(publish, /persist-credentials: false/);
});
