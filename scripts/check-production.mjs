/** Check the exact build directories that WXT zips for both stores. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const { feed_224: model } = await readJson(join(root, 'lib/detectors/local-models.json'));
const { version } = await readJson(join(root, 'package.json'));
const researchTokens = [
  'api.openai.com',
  'content_provenance_checks',
  'Before you buy',
  'rensa-review-toggle',
  'OpenAI API setup',
  'RENSA_SAVE_PAGE_THUMBNAILS',
  'RENSA_GET_PAGE_THUMBNAILS',
];

for (const target of ['chrome-mv3', 'firefox-mv2']) {
  const output = join(root, '.output', target);
  const manifest = await readJson(join(output, 'manifest.json'));
  assert.equal(manifest.version, version);
  assert.deepEqual(manifest.permissions.filter(value => !value.includes('://')).sort(), target === 'chrome-mv3' ? ['offscreen', 'storage'] : ['storage']);
  const hosts = [...(manifest.host_permissions ?? []), ...manifest.permissions.filter(value => value.includes('://'))];
  if (target === 'firefox-mv2') {
    assert.deepEqual(manifest.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
  }
  assert.ok(hosts.includes('https://*.vinted.net/*'));
  assert.ok(hosts.every(host => /^https:\/\/\*\.vinted\.[a-z.]+\/\*$/.test(host)));
  const names = await readdir(output, { recursive: true });
  assert.deepEqual(names.filter(name => name.endsWith('.onnx')), [model.file]);
  const digest = createHash('sha256').update(await readFile(join(output, model.file))).digest('hex');
  assert.equal(digest, model.version);
  for (const name of names.filter(name => /\.(?:html|m?js)$/.test(name))) {
    const code = await readFile(join(output, name), 'utf8');
    for (const token of researchTokens) assert.ok(!code.includes(token), `${target}/${name} includes ${token}`);
  }
  console.log(`PASS: ${target} production permissions, local-only code and DINO Accurate checksum`);
}
