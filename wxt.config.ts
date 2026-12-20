import { defineConfig } from 'wxt';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VINTED_MATCHES } from './lib/vinted';
import models from './lib/detectors/local-models.json';

const isResearch = (mode: string) => mode === 'development' || mode === 'research';
const feedPath = (side: number) => resolve('../models/fingerprint/vinted-dino-2026-12-20', String(side));

function feedModels() {
  return Object.fromEntries([168, 224].map(side => {
    const report = JSON.parse(readFileSync(resolve(feedPath(side), 'report.json'), 'utf8'));
    const digest = createHash('sha256').update(readFileSync(resolve(feedPath(side), 'model.onnx'))).digest('hex');
    if (digest !== report.model_sha256 || report.side !== side) throw new Error(`Invalid feed model ${side}`);
    return [`feed_${side}`, {
      label: side === 224 ? 'DINO · Accurate' : 'DINO · Fast', version: digest,
      file: `models/feed-${side}/model.onnx`, preprocess: 'overview', inputName: 'pixels',
      shape: [1, 3, side, side] as const, outputName: 'image_logit', defaultThreshold: report.threshold,
    }];
  }));
}

export default defineConfig({
  zip: {
    excludeSources: ['lib/detectors/vendor/ort-synthid.mjs', 'public/ort-synthid/**', 'public/Screenshot *'],
  },
  vite: ({ mode }) => ({
    define: {
      __RENSA_RESEARCH__: JSON.stringify(isResearch(mode)),
      __RENSA_FEED_MODELS__: JSON.stringify(mode === 'preview' ? feedModels() : null),
    },
  }),
  hooks: {
    'build:publicAssets': (wxt, files) => {
      for (const file of ['LICENSE', 'NOTICE', 'TRADEMARKS.md']) {
        files.push({ absoluteSrc: resolve(file), relativeDest: file === 'LICENSE' ? 'LICENSE.txt' : file });
      }
      if (isResearch(wxt.config.mode)) return;
      const releaseModel = wxt.config.mode === 'preview' ? models.openai_trace_v3.file : models.feed_224.file;
      const releaseAssets = files.filter(({ relativeDest }) => {
        if (relativeDest.startsWith('Screenshot ')) return false;
        return !relativeDest.startsWith('models/') || relativeDest === releaseModel
          || relativeDest === releaseModel.replace('model.onnx', 'provenance.json');
      });
      files.splice(0, files.length, ...releaseAssets);
      if (wxt.config.mode === 'preview') {
        for (const model of Object.values(feedModels())) {
          files.push({ absoluteSrc: resolve(feedPath(model.shape[2]), 'model.onnx'), relativeDest: model.file });
        }
      }
    },
  },
  manifest: ({ browser, mode }) => {
    const research = isResearch(mode);
    const preview = mode === 'preview';
    return {
      name: preview ? 'Rensa — Detector Preview' : research ? 'Rensa — Research' : 'Rensa — Hide AI Listings from Vinted',
      description: research
        ? 'Local image detection and review collection for Rensa development.'
        : 'Mark or hide Vinted listings with covers that may be AI-generated. Detection runs in your browser.',
      permissions: ['storage', ...(research ? ['activeTab', 'downloads'] : []), ...(browser === 'chrome' ? ['offscreen'] : [])],
      host_permissions: ['https://*.vinted.net/*', ...VINTED_MATCHES, ...(research ? ['https://api.openai.com/*'] : [])],
      content_security_policy: {
        extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
      },
      ...(browser === 'firefox' ? {
        browser_specific_settings: {
          gecko: {
            id: preview ? 'rensa-preview@rensa.app' : research ? 'rensa-research@rensa.app' : 'rensa@rensa.app',
            strict_min_version: '140.0',
            data_collection_permissions: { required: research ? ['websiteContent', 'authenticationInfo'] : ['none'] },
          },
          gecko_android: { strict_min_version: '142.0' },
        },
      } : {}),
    };
  },
});
