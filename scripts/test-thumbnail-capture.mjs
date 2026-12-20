/** Integration smoke test with mocked extension APIs; never contacts Vinted/OpenAI. */
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import { execFileSync } from 'node:child_process';

const root = resolve(import.meta.dirname, '..');
const out = mkdtempSync(join(tmpdir(), 'rensa-thumbnail-test-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0ZkAAAAASUVORK5CYII=', 'base64');
const nativeFetch = globalThis.fetch;
for (const mode of ['chrome', 'firefox', 'limited']) {
  const storage = {}; const listeners = []; const downloads = []; const calls = [];
  const browser = {
    runtime: { id: 'test-extension', onMessage: { addListener: f => listeners.push(f) } },
    storage: { local: { get: async key => ({ [key]: storage[key] }), set: async values => Object.assign(storage, values) } },
    downloads: {
      download: async ({ url, filename }) => { const bytes = Buffer.from(await (await nativeFetch(url)).arrayBuffer()); downloads.push({ filename, bytes }); return downloads.length; },
      search: async () => [{ state: 'complete', exists: true }],
      onChanged: { addListener() {}, removeListener() {} },
    },
  };
  class ChromeURL extends URL {}
  Object.defineProperty(ChromeURL, 'createObjectURL', { value: undefined });
  const context = vm.createContext({ URL: mode === 'chrome' ? ChromeURL : URL, Blob, TextEncoder, Uint8Array, Uint32Array, DataView, Map, Set, crypto: webcrypto, AbortSignal, btoa, setTimeout, clearTimeout, console,
    fetch: async url => {
      assert.match(url, /^https:\/\/images1\.vinted\.net\//); calls.push(url);
      if (mode === 'limited' && calls.length === 2) return new Response('', { status: 429 });
      return new Response(png, { headers: { 'Content-Type': 'image/png' } });
    },
  });
  const cache = new Map();
  function load(path) {
    path = resolve(path); if (cache.has(path)) return cache.get(path);
    const exports = {}; cache.set(path, exports);
    const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = name => name === 'wxt/browser' ? { browser } : load(resolve(dirname(path), name + '.ts'));
    vm.runInContext(`(function(require,exports){${code}\n})`, context, { filename: path })(require, exports);
    return exports;
  }
  load(join(root, 'lib/save-thumbnails.ts')).registerThumbnailCapture();
  const item = id => ({ listingId: String(id), listingUrl: `https://www.vinted.se/items/${id}-jumper`, imageUrl: `https://images1.vinted.net/${id}.png`, title: 'Jumper' });
  const message = { type: 'RENSA_SAVE_PAGE_THUMBNAILS', page: { pageUrl: 'https://www.vinted.se/catalog', items: [item(1), item(1), item(2), item(3)] } };
  const bad = await listeners[0]({ ...message, page: { ...message.page, items: [{ ...item(1), imageUrl: 'https://example.com/leak' }] } }, { id: browser.runtime.id });
  assert.ok(bad.error); assert.equal(calls.length, 0);
  const started = await listeners[0](message, { id: browser.runtime.id }); assert.ok(started.started);
  const repeated = await listeners[0](message, { id: browser.runtime.id }); assert.ok(repeated.error);
  const end = Date.now() + 15000;
  while (storage.rensaThumbnailCaptureV1?.state === 'running' && Date.now() < end) await new Promise(r => setTimeout(r, 20));
  const progress = storage.rensaThumbnailCaptureV1; assert.equal(progress.state, 'complete', JSON.stringify(progress));
  assert.equal(downloads.length, 1); assert.equal(calls.length, mode === 'limited' ? 2 : 3);
  const path = join(out, mode + '.zip'); writeFileSync(path, downloads[0].bytes);
  const script = `import zipfile,json,hashlib,base64,sys\nz=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None\nm=json.loads(z.read('manifest.json'));images=[n for n in z.namelist() if n.startswith('images/')]\nassert len(images)==1;data=z.read(images[0]);assert data==base64.b64decode(sys.argv[2]);assert m['uniqueImages']==1\nassert len(m['items'])==3;assert all(r['synthidStatus']=='not_checked' and r['label']=='unreviewed' for r in m['items'])\nassert [r['status'] for r in m['items']]==(['saved','failed','not_attempted'] if sys.argv[3]=='limited' else ['saved']*3)\nassert all(r['sha256']==hashlib.sha256(data).hexdigest() for r in m['items'] if r['status']=='saved')\n`;
  execFileSync('python3', ['-c', script, path, png.toString('base64'), mode]);
  console.log('PASS:', mode, 'download, ZIP CRCs, exact bytes, listing/hash deduplication, manifest, no verification requests, concurrent-click guard', mode === 'limited' ? 'and stop on 429' : '');
}
console.log('Test archives:', out);
