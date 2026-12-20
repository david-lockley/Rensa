import type { CheckResponse, DetectorId, Settings, OpenAICaptureContext } from '../types';

type CaptureContext = OpenAICaptureContext;
type Runner = (imageUrl: string, settings: Settings, context?: CaptureContext) => Promise<CheckResponse>;

/** Lazy imports keep unused model code out of the initial background bundle. */
const runners: Partial<Record<DetectorId, () => Promise<Runner>>> = {
  local: async () => {
    const { checkLocalModel } = await import('./local-model');
    return (url, settings) => checkLocalModel(url, settings.modelThreshold, settings.localModel);
  },
  ...(__RENSA_RESEARCH__ ? {
    openai: async (): Promise<Runner> => {
      const { checkOpenAI } = await import('./openai');
      return (url, settings, context) => (settings.openaiApiKey || context?.review)
        ? checkOpenAI(url, settings.openaiApiKey, context)
        : Promise.resolve({ verdict: 'unknown', reason: 'Add an OpenAI API key in Rensa' });
    },
  } : {}),
};

export async function checkImage(imageUrl: string, detector: DetectorId, settings: Settings, context?: CaptureContext): Promise<CheckResponse> {
  const load = runners[detector];
  if (!load) return { verdict: 'unknown', reason: 'Detector unavailable' };
  return (await load())(imageUrl, settings, context);
}
