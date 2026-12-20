import * as ort from './vendor/ort-synthid.mjs';
import { createGpuModel, type GpuModel } from './dino-gpu.js';
import layout from './dino-layout.json';
import { browser } from 'wxt/browser';
import { overviewInput, pairedInput } from './synthid-preprocess.js';
import { LOCAL_MODELS, type LocalModel } from './local-models';
import type { CheckResponse } from '../types';
const preprocessors = { paired160: pairedInput, overview: overviewInput };
let active: { key: string; task: Promise<ort.InferenceSession> } | undefined;
async function session(selected: LocalModel): Promise<ort.InferenceSession> {
  const definition = LOCAL_MODELS[selected]!;
  const key = `${selected}:${definition.version}`;
  if (active?.key !== key) {
    if (active) await (await active.task).release();
    const base = new URL('.', browser.runtime.getURL('/popup.html'));
    ort.env.wasm.wasmPaths = new URL('ort-synthid/', base).href;
    ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = false;
    const task = ort.InferenceSession.create(new URL(definition.file, base).href, { executionProviders: ['wasm'] });
    const current = { key, task }; active = current;
    void task.catch(() => { if (active === current) active = undefined; });
  }
  return active!.task;
}
let gpu: GpuModel | undefined;
let gpuUnavailable = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function releaseGpu() {
  clearTimeout(idleTimer);
  gpu?.release();
  gpu = undefined;
}

async function predict(pixels: Float32Array, selected: LocalModel): Promise<number> {
  const definition = LOCAL_MODELS[selected]!;
  if (definition.version === layout.version && !gpuUnavailable && 'gpu' in navigator) {
    clearTimeout(idleTimer);
    try {
      if (!gpu) {
        const base = new URL('.', browser.runtime.getURL('/popup.html'));
        const response = await fetch(new URL(definition.file, base));
        if (!response.ok) throw new Error('Model unavailable');
        gpu = await createGpuModel(await response.arrayBuffer(), layout);
      }
      const result = await gpu.predict(pixels);
      idleTimer = setTimeout(releaseGpu, 90_000);
      return result;
    } catch {
      releaseGpu();
      gpuUnavailable = true;
    }
  } else if (gpu) {
    releaseGpu();
  }

  const input = new ort.Tensor('float32', pixels, definition.shape);
  try {
    const engine = await session(selected);
    const output = await engine.run({ [definition.inputName]: input });
    try {
      return Number(output[definition.outputName]?.data[0]);
    } finally {
      Object.values(output).forEach(value => value.dispose());
    }
  } finally {
    input.dispose();
  }
}

export async function checkLocalModel(imageUrl: string, threshold: number, selected: LocalModel): Promise<CheckResponse> {
  const definition = LOCAL_MODELS[selected];
  if (!definition) throw new Error('Unknown local model');
  const url = new URL(imageUrl);
  if (url.protocol !== 'https:' || !/(^|\.)vinted\.net$/.test(url.hostname)) return { verdict: 'unknown', reason: 'Unsupported image host' };
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(`Image download failed (${response.status})`);
  const blob = await response.blob();
  if (!blob.type.startsWith('image/') || blob.size > 20_000_000) throw new Error('Unsupported image');
  const prepare = preprocessors[definition.preprocess as keyof typeof preprocessors];
  const side = definition.shape[2];
  if (!prepare || !side || side !== definition.shape[3]) throw new Error('Invalid local model input');
  const raw = await predict(await prepare(blob, side), selected);
  if (!Number.isFinite(raw)) throw new Error('Invalid local model output');
  const score = 1 / (1 + Math.exp(-raw));
  return { verdict: score >= threshold ? 'detected' : 'not_detected', source: 'local', score,
    reason: `Local image score ${score.toFixed(3)}` };
}
