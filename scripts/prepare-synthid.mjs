/** Package the active model registry and runtime for both browser targets. */
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const definitions = JSON.parse(await readFile(new URL('../lib/detectors/local-models.json', import.meta.url), 'utf8'));
const root = new URL('../', import.meta.url);
const layout = JSON.parse(await readFile(new URL('lib/detectors/dino-layout.json', root), 'utf8'));
if (layout.version !== definitions.feed_224.version) throw new Error('Rebuild the DINO GPU layout for these weights');
for (const name of ['resnet18', 'resnet34', 'efficientnet_b0']) {
  await rm(new URL(`public/models/gpt-synthid/${name}.onnx`, root), { force: true });
}
for (const [id, definition] of Object.entries(definitions)) {
  const source = new URL(definition.source, root), target = new URL(`public/${definition.file}`, root);
  const data = await readFile(source).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return readFile(target);
  });
  const digest = createHash('sha256').update(data).digest('hex');
  if (digest !== definition.version) throw new Error(`Model checksum mismatch: ${id}`);
  await mkdir(new URL('.', target), { recursive: true }); await writeFile(target, data);
  await writeFile(new URL('provenance.json', target), JSON.stringify({ id, sha256: digest, bytes: data.length,
    input: definition.shape, threshold: definition.defaultThreshold,
    note: id === 'feed_224' ? 'Local visual classification of Vinted covers. Scores are uncalibrated.' : 'Experimental OpenAI-origin classifier. Not an official SynthID decoder.',
    backbone: id === 'feed_224' ? 'DINOv2 ViT-S/14 with a linear classifier trained on Vinted reviews.' : 'ImageNet-pretrained MobileNetV3-Small from torchvision; fine-tuned locally.',
  }, null, 2) + '\n');
}
const runtime = new URL('node_modules/onnxruntime-web/dist/', root), runtimeTarget = new URL('public/ort-synthid/', root);
await mkdir(runtimeTarget, { recursive: true });
for (const name of await readdir(runtimeTarget)) await rm(new URL(name, runtimeTarget), { force: true });
const wasmName = 'ort-wasm-simd-threaded';
const vendor = new URL('lib/detectors/vendor/', root);
for (const name of [`${wasmName}.mjs`, `${wasmName}.wasm`]) {
  await copyFile(new URL(name, runtime), new URL(name, runtimeTarget));
}

const ort = await readFile(new URL('ort.wasm.min.mjs', runtime), 'utf8');
// ORT 1.31.1 supports arbitrary module URLs. Rensa only needs the matching local
// WASM factory. A literal extension-relative URL works from both the background
// page and Chrome’s offscreen page. Keep the loader separate from the IIFE build.
const dynamicImport = /async\s+([a-zA-Z_$][\w$]*)=>\(await import\(\/\*webpackIgnore:true\*\/ \/\*@vite-ignore\*\/\1\)\)\.default/g;
if (Array.from(ort.matchAll(dynamicImport)).length !== 1) {
  throw new Error('ONNX Runtime Web loader changed. Review the packaged WASM module integration.');
}
const packagedImport = `async()=> (await import(/* @vite-ignore */ "/ort-synthid/${wasmName}.mjs")).default`;
await writeFile(new URL('ort-synthid.mjs', vendor), ort.replace(dynamicImport, packagedImport));
