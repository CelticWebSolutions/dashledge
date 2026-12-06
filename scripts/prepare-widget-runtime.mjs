// Puts the Node runtime bundled widgets' collectors run on into src-tauri/runtime/ for a
// Windows or Linux build: node.exe or node, and Node's LICENSE. tauri.windows.conf.json and
// tauri.linux.conf.json run it before every build; the Mac keeps prepare-widget-runtime.sh,
// which also signs Node and prepares the plan SDKs.
//
// It downloads one pinned official Node release and checks it against the SHA-256 below,
// taken from nodejs.org's SHASUMS256.txt.asc for that release, whose signature was checked
// against a Node releaser's key. WIDGET_NODE names a node or node.exe from an official
// distribution instead, for a build without network access.
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const VERSION = 'v24.23.0';
export const RELEASES = {
  'win32-x64': {file: `node-${VERSION}-win-x64.zip`, sha256: '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772'},
  'win32-arm64': {file: `node-${VERSION}-win-arm64.zip`, sha256: 'aae1d7736df4a9ba8d29aa4e15690b067f3444d19c1988ffddc9edfa7e9fc348'},
  'linux-x64': {file: `node-${VERSION}-linux-x64.tar.xz`, sha256: '2fc22187ff0f84142061112bb34fa8e1f5161172f0735b8aa98ba45917fa2369'},
  'linux-arm64': {file: `node-${VERSION}-linux-arm64.tar.xz`, sha256: '2887a787e600588c0bac69748f8544b5627aff1e6957634225e6f59940297d7b'},
};

/// Where the binary and its LICENSE sit inside a release archive.
export function layout(platform, file) {
  const folder = file.replace(/\.(zip|tar\.xz)$/, '');
  return platform === 'win32'
    ? {node: `${folder}/node.exe`, license: `${folder}/LICENSE`}
    : {node: `${folder}/bin/node`, license: `${folder}/LICENSE`};
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function fail(message) {
  console.error(message);
  process.exit(1);
}

async function download(release, cache) {
  const archive = join(cache, release.file);
  if (existsSync(archive) && sha256(readFileSync(archive)) === release.sha256) return archive;
  const reply = await fetch(`https://nodejs.org/dist/${VERSION}/${release.file}`, {redirect: 'error'});
  if (!reply.ok) fail(`Couldn't download ${release.file}: HTTP ${reply.status}.`);
  const bytes = Buffer.from(await reply.arrayBuffer());
  if (sha256(bytes) !== release.sha256) fail(`${release.file} doesn't match its pinned SHA-256.`);
  mkdirSync(cache, {recursive: true});
  writeFileSync(archive, bytes);
  return archive;
}

async function main() {
  const {platform, arch} = process;
  if (platform !== 'win32' && platform !== 'linux') fail('The Mac build prepares its runtime with prepare-widget-runtime.sh.');
  const tauri = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri');
  const runtime = join(tauri, 'runtime');
  // Downloads and unpacking stay out of runtime/, which the app bundles whole.
  const cache = join(tauri, 'target', 'widget-runtime');
  const target = join(runtime, platform === 'win32' ? 'node.exe' : 'node');
  const version = path => execFileSync(path, ['--version'], {encoding: 'utf8'}).trim();

  let node, license, scratch;
  if (process.env.WIDGET_NODE) {
    node = process.env.WIDGET_NODE;
    license = join(dirname(node), platform === 'win32' ? 'LICENSE' : '../LICENSE');
    if (!existsSync(license)) fail('Set WIDGET_NODE to the node in an official Node distribution, which has its LICENSE.');
  } else {
    if (existsSync(target) && version(target) === VERSION) return;
    const release = RELEASES[`${platform}-${arch}`] ?? fail(`No pinned Node release for ${platform}-${arch}.`);
    const archive = await download(release, cache);
    scratch = mkdtempSync(join(cache, 'unpack-'));
    const inside = layout(platform, release.file);
    // tar reads both: Windows 10 and later ship bsdtar, which opens zip files.
    execFileSync('tar', ['-xf', archive, '-C', scratch, inside.node, inside.license], {stdio: 'inherit'});
    node = join(scratch, inside.node);
    license = join(scratch, inside.license);
  }
  try {
    if (Number(version(node).replace(/^v/, '').split('.')[0]) < 24) fail('Bundled widgets need Node 24 or later.');
    mkdirSync(runtime, {recursive: true});
    copyFileSync(node, target);
    if (platform !== 'win32') chmodSync(target, 0o755);
    copyFileSync(license, join(runtime, 'Node.LICENSE'));
    execFileSync(target, ['-e', 'new WebAssembly.Module(Uint8Array.of(0,97,115,109,1,0,0,0))'], {stdio: 'inherit'});
    console.log(`Widget runtime: Node ${version(target)} in ${target}`);
  } finally {
    if (scratch) rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
