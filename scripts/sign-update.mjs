#!/usr/bin/env node
// Signs a release's checksum files, so Dashledge on Windows and Linux can trust an update it
// downloads. For each `<asset>.sha256` in the folder it writes `<asset>.sha256.sig`: the
// base64 Ed25519 signature of that checksum file's exact bytes. The app checks it against
// the public key in `src-tauri/update-key.pub`, which is built into the app, then checks the asset's SHA-256 against
// the signed line, which also names the asset, so a signature can't be moved to another file.
//
// The private key is a PKCS#8 PEM in UPDATE_SIGNING_KEY. Only the release attach job in
// `.github/workflows/packages.yml` sees it, through the `update-signing` environment, which
// deploys only from `v*` tags. A backup copy is in the maintainer's Keychain.
//
//   UPDATE_SIGNING_KEY="$(cat key.pem)" node scripts/sign-update.mjs <folder>
import {createPrivateKey, createPublicKey, sign, verify} from 'node:crypto';
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

export function signFolder(folder, pem) {
  if (!pem) throw new Error('Set UPDATE_SIGNING_KEY to the update-signing private key.');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The update-signing key must be Ed25519.');
  const publicKey = createPublicKey(key);
  const signed = [];
  for (const name of readdirSync(folder).filter(n => n.endsWith('.sha256')).sort()) {
    const body = readFileSync(join(folder, name));
    const signature = sign(null, body, key);
    if (!verify(null, body, publicKey, signature)) throw new Error(`Could not verify the signature of ${name}.`);
    writeFileSync(join(folder, name + '.sig'), signature.toString('base64') + '\n');
    signed.push(name);
  }
  if (!signed.length) throw new Error(`No .sha256 files to sign in ${folder}.`);
  return signed;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const folder = process.argv[2];
    if (!folder) throw new Error('Usage: node scripts/sign-update.mjs <folder>');
    for (const name of signFolder(folder, process.env.UPDATE_SIGNING_KEY)) console.log(`Signed ${name}`);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
