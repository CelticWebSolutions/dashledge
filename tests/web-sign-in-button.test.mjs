import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';

// The Sign in in a window button under a web page's address (`ui/package-settings.js`): on
// the Mac and Windows, outside the Edge, and never on Linux. `ui/platform.js` reads the
// system once, as it loads, so each system draws its forms in a worker of its own.
const SCHEMA = [{id: 'address', type: 'text', label: 'Address', default: ''}, {id: 'title', type: 'text', label: 'Title', default: ''}];
const LABEL = 'Sign in in a window';

if (!isMainThread) {
  class FakeElement extends EventTarget {
    constructor(tag) {
      super();
      Object.assign(this, {tagName: tag.toUpperCase(), children: [], className: '', textContent: '', value: '', hidden: false, dataset: {}});
    }
    setAttribute() {}
    append(...nodes) { for (const node of nodes) if (typeof node !== 'string') this.children.push(node); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  }
  Object.defineProperty(globalThis, 'navigator', {value: {userAgent: workerData.agent}, configurable: true});
  globalThis.document = {createElement: tag => new FakeElement(tag), activeElement: null};
  globalThis.localStorage = {getItem: () => null, setItem() {}};
  const calls = [];
  globalThis.window = new EventTarget();
  window.__TAURI__ = {core: {invoke: async (cmd, args) => {
    calls.push([cmd, args]);
    if (args.address === 'refused') throw new Error('Web pages need a web address');
  }}};
  const {settingsForm} = await import('../ui/package-settings.js');
  const all = node => [node, ...node.children.flatMap(all)];
  const form = (options, address = 'grafana.lan') => settingsForm({schema: SCHEMA, draft: {address, title: ''}, ...options});
  // Which fields carry the button, by label.
  const fields = options => form(options).children.filter(field => all(field).some(n => n.textContent === LABEL)).map(field => field.children[0].textContent);
  const press = async address => {
    const nodes = all(form({webview: 'address'}, address)), open = nodes.find(n => n.textContent === LABEL);
    if (!open) return null;
    calls.length = 0;
    await open.onclick();
    return {calls: [...calls], said: nodes.find(n => n.className.includes('package-settings-status')).textContent};
  };
  parentPort.postMessage({
    settings: fields({webview: 'address'}), edge: fields({webview: 'address', touch: true}), plain: fields({}),
    opened: await press('  grafana.lan '), empty: await press(' '), refused: await press('refused'),
  });
} else {
  const on = agent => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {workerData: {agent}});
    worker.once('message', resolve);
    worker.once('error', reject);
  });
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
  const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

  for (const [name, agent] of [['the Mac', MAC], ['Windows', WINDOWS]]) {
    test(`on ${name}, Settings offers the sign-in window under the page's address, and the Edge doesn't`, async () => {
      const got = await on(agent);
      assert.deepEqual(got.settings, ['Address'], 'under the address setting only');
      assert.deepEqual(got.edge, [], 'not on the touch display');
      assert.deepEqual(got.plain, [], 'not for a package without a web page');
      assert.deepEqual(got.opened.calls, [['web_view_sign_in', {address: 'grafana.lan'}]]);
      assert.deepEqual(got.empty.calls, [], 'an empty address opens nothing');
      assert.match(got.empty.said, /address first/);
      assert.equal(got.refused.said, 'Web pages need a web address');
    });
  }

  test('on Linux, the sign-in window isn’t offered anywhere', async () => {
    const got = await on(LINUX);
    assert.deepEqual([got.settings, got.edge, got.plain], [[], [], []]);
  });
}
