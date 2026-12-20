import { registerThumbnailCapture } from '../lib/save-thumbnails';
import { browser } from 'wxt/browser';
import { checkImage } from '../lib/detectors';
import { getSettings } from '../lib/settings';
import { LOCAL_MODELS } from '../lib/detectors/local-models';
import type { CheckRequest, CheckResponse, DetectorId, ReviewContext, OpenAICaptureContext } from '../lib/types';

type OffscreenApi = {
  createDocument(options: { url: string; reasons: ['WORKERS']; justification: string }): Promise<void>;
};
type ChromeExtensionApi = {
  offscreen?: OffscreenApi;
  runtime?: {
    getContexts?: (filter: { contextTypes: ['OFFSCREEN_DOCUMENT']; documentUrls: string[] }) => Promise<unknown[]>;
  };
};

const CACHE_KEY = 'rensaLocalModelResultsV2';
const MAX_CACHED = 600;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type StoredResult = { result: CheckResponse; at: number };

export default defineBackground(() => {
  if (__RENSA_RESEARCH__) registerThumbnailCapture();
  const pending = new Map<string, Promise<CheckResponse>>();
  const stored = new Map<string, StoredResult>();
  const hydrated = browser.storage.local.get(CACHE_KEY).then(value => {
    for (const [key, record] of Object.entries((value[CACHE_KEY] || {}) as Record<string, StoredResult>)) {
      if (record?.result?.verdict !== 'unknown' && Date.now() - record.at < CACHE_TTL_MS) stored.set(key, record);
    }
  });
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleSave(): void {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void browser.storage.local.set({ [CACHE_KEY]: Object.fromEntries(stored) });
    }, 1000);
  }
  function remember(key: string, result: CheckResponse): void {
    if (result.verdict === 'unknown') return;
    stored.delete(key);
    stored.set(key, { result, at: Date.now() });
    while (stored.size > MAX_CACHED) stored.delete(stored.keys().next().value!);
    scheduleSave();
  }

  let localLane: Promise<unknown> = Promise.resolve();
  let openaiLane: Promise<unknown> = Promise.resolve();
  const COOLDOWN_KEY = 'rensaOpenAICooldownUntil';
  const cooldownLoaded = __RENSA_RESEARCH__ ? browser.storage.local.get(COOLDOWN_KEY).then(value => { openaiCooldownUntil = Math.max(openaiCooldownUntil, Number(value[COOLDOWN_KEY]) || 0); }) : undefined;
  let openaiCooldownUntil = 0;
  let creatingInferenceDocument: Promise<void> | undefined;

  async function checkLocalImage(imageUrl: string, settings: Awaited<ReturnType<typeof getSettings>>): Promise<CheckResponse> {
    const chromeApi = (globalThis as typeof globalThis & { chrome?: ChromeExtensionApi }).chrome;
    if (!chromeApi?.offscreen) return checkImage(imageUrl, 'local', settings);

    const pageUrl = (browser.runtime.getURL as (path: string) => string)('inference.html');
    const contexts = await chromeApi.runtime?.getContexts?.({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [pageUrl],
    });
    if (!contexts?.length) {
      if (!creatingInferenceDocument) {
        creatingInferenceDocument = chromeApi.offscreen.createDocument({
          url: 'inference.html',
          reasons: ['WORKERS'],
          justification: 'Run the local image detector and its WebAssembly worker outside the service worker.',
        }).finally(() => { creatingInferenceDocument = undefined; });
      }
      try {
        await creatingInferenceDocument;
      } catch (error) {
        // The service worker may have restarted while the offscreen page stayed open.
        const active = await chromeApi.runtime?.getContexts?.({
          contextTypes: ['OFFSCREEN_DOCUMENT'],
          documentUrls: [pageUrl],
        });
        if (!active?.length) throw error;
      }
    }

    return browser.runtime.sendMessage({
      type: 'RENSA_OFFSCREEN_CHECK_IMAGE',
      imageUrl,
      threshold: settings.modelThreshold,
      model: settings.localModel,
    }) as Promise<CheckResponse>;
  }
  browser.runtime.onMessage.addListener((message: CheckRequest) => {
    if (message?.type !== 'RENSA_CHECK_IMAGE' || typeof message.imageUrl !== 'string'
      || (message.detector !== 'local' && message.detector !== 'openai')) return;
    if (!__RENSA_RESEARCH__ && (message.detector !== 'local' || message.review || message.mode !== 'automatic')) return;
    const detector: DetectorId = __RENSA_RESEARCH__ ? message.detector : 'local';
    if (message.review && (detector !== 'openai' || message.mode !== 'manual'
      || !['looks_genuine', 'looks_ai'].includes(message.review.assessment))) {
      return Promise.resolve({ verdict: 'unknown', reason: 'Invalid manual review' } satisfies CheckResponse);
    }
    if (message.mode === 'automatic' && detector !== 'local') {
      return Promise.resolve({ verdict: 'unknown', reason: 'Automatic OpenAI checks are disabled' } satisfies CheckResponse);
    }
    return getSettings().then(requestSettings => {
    const review: ReviewContext | undefined = __RENSA_RESEARCH__ && message.review ? {
      assessment: message.review.assessment,
      localPrediction: {
        model: requestSettings.localModel,
        version: LOCAL_MODELS[requestSettings.localModel]!.version,
        score: message.review.localPrediction?.model === requestSettings.localModel
          && message.review.localPrediction?.version === LOCAL_MODELS[requestSettings.localModel]!.version
          && Number.isFinite(message.review.localPrediction.score)
          ? message.review.localPrediction.score : undefined,
        threshold: Number.isFinite(message.review.localPrediction?.threshold)
          ? Math.max(0, Math.min(1, message.review.localPrediction!.threshold)) : requestSettings.modelThreshold,
        imageUrl: message.imageUrl,
      },
    } : undefined;
    const identity = detector === 'local' ? `${detector}:${requestSettings.localModel}:${LOCAL_MODELS[requestSettings.localModel]!.version}` : `${detector}:capture-v1`;
    const baseKey = detector === 'local' && /^\d+$/.test(message.listingId || '')
      ? `${identity}:listing:${message.listingId}:${message.imageUrl}` : `${identity}:${message.imageUrl}`;
    const key = review ? `${baseKey}:review:${JSON.stringify(review)}` : baseKey;
    let task = pending.get(key);
    if (!task) {
      const lane = detector === 'openai' ? openaiLane : localLane;
      task = lane.then(async (): Promise<CheckResponse> => {
        await hydrated;
        const settings = { ...await getSettings(), localModel: requestSettings.localModel };
        if (message.mode === 'automatic' && !settings.automaticChecks) {
          return { verdict: 'unknown', reason: 'Automatic checks are off' };
        }
        const cached = stored.get(key)?.result;
        if (cached && !review && !(detector === 'openai' && cached.verdict === 'detected' && !cached.savedFiles?.length)) {
          return detector === 'local' && cached.score !== undefined
            ? { ...cached, verdict: cached.score >= settings.modelThreshold ? 'detected' : 'not_detected' }
            : cached;
        }
        let verificationSkip: OpenAICaptureContext['verificationSkip'] = review && settings.queueReviews
          ? { reason: 'Queued for background verification' } : undefined;
        if (detector === 'openai') {
          await cooldownLoaded;
          if (Date.now() < openaiCooldownUntil) {
            verificationSkip = { retryAfterMs: openaiCooldownUntil - Date.now(), reason: `OpenAI checks paused for ${Math.ceil((openaiCooldownUntil - Date.now()) / 1000)} more seconds` };
            if (!review) return { verdict: 'unknown', ...verificationSkip };
          }
        }
        const result = detector === 'local'
          ? await checkLocalImage(message.imageUrl, settings)
          : await checkImage(message.imageUrl, detector, settings, { listingId: message.listingId, listingUrl: message.listingUrl, review, verificationSkip });
        result.source ??= detector;
        if (detector === 'local') result.checkedImageUrl = message.imageUrl;
        if (detector === 'openai' && result.retryAfterMs && result.verificationStatus !== 'pending') {
          openaiCooldownUntil = Date.now() + result.retryAfterMs;
          await browser.storage.local.set({ [COOLDOWN_KEY]: openaiCooldownUntil });
        }
        if (!review) remember(key, result);
        return result;
      }).catch(error => ({
        verdict: 'unknown' as const,
        reason: error instanceof Error ? `Check failed: ${error.message}` : 'Check failed',
      }));
      pending.set(key, task);
      if (detector === 'openai') openaiLane = task;
      else localLane = task;
      void task.then(() => {
        if (pending.get(key) === task) pending.delete(key);
      });
    }
    return task;
    });
  });
});
