import definitions from './local-models.json';
type FeedModel = 'feed_168' | 'feed_224';
type ModelDefinition = Omit<typeof definitions.openai_trace_v3, 'source'>;
declare const __RENSA_FEED_MODELS__: Record<FeedModel, ModelDefinition> | null;
const feed = typeof __RENSA_FEED_MODELS__ === 'undefined' ? null : __RENSA_FEED_MODELS__;
export const IS_PREVIEW = Boolean(feed);
export type LocalModel = keyof typeof definitions | FeedModel;
export const LOCAL_MODELS: Partial<Record<LocalModel, ModelDefinition>> = feed
  ? { ...feed, openai_trace_v3: { ...definitions.openai_trace_v3, label: 'V3 · Original' } }
  : definitions;
export const DEFAULT_LOCAL_MODEL: LocalModel = 'feed_224';
export const DEFAULT_LOCAL_THRESHOLD = feed ? feed.feed_224.defaultThreshold : definitions.feed_224.defaultThreshold;
export const LOCAL_MODEL_SETTINGS_VERSION = 'openai-trace-mobilenet-v1';
export function normalizeSettings<T extends { localModel: LocalModel; modelThreshold: number }>(settings: T, version?: string): T {
  if (version !== LOCAL_MODEL_SETTINGS_VERSION || !Object.hasOwn(LOCAL_MODELS, settings.localModel)) {
    return { ...settings, localModel: DEFAULT_LOCAL_MODEL, modelThreshold: DEFAULT_LOCAL_THRESHOLD };
  }
  const localModel = __RENSA_RESEARCH__ || IS_PREVIEW ? settings.localModel : DEFAULT_LOCAL_MODEL;
  const previousDefault = LOCAL_MODELS[settings.localModel]?.defaultThreshold;
  const migrateDefault = localModel !== settings.localModel && settings.modelThreshold === previousDefault;
  const modelThreshold = migrateDefault || !Number.isFinite(settings.modelThreshold)
    ? LOCAL_MODELS[localModel]!.defaultThreshold
    : Math.min(1, Math.max(0, settings.modelThreshold));
  return { ...settings, localModel, modelThreshold };
}
