import { browser } from 'wxt/browser';
import { DEFAULT_SETTINGS, type Settings } from './types';
import { LOCAL_MODEL_SETTINGS_VERSION, normalizeSettings } from './detectors/local-models';
const KEY = 'rensaSettings';
type SavedSettings = Partial<Settings> & { modelVersion?: string };

function resolveSettings(saved?: SavedSettings): Settings {
  const hidePosts = saved?.hidePosts ?? !saved?.showOverlay;
  const showOverlay = saved?.showOverlay ?? (saved?.hidePosts === false);
  const settings = normalizeSettings({ ...DEFAULT_SETTINGS, ...saved, hidePosts, showOverlay }, saved?.modelVersion);
  // Preserve the page appearance for users who previously selected Leave as is.
  if (!hidePosts && !showOverlay) return { ...settings, hidePosts: true, automaticChecks: false };
  return settings;
}

export async function getSettings(): Promise<Settings> {
  const stored = await browser.storage.local.get(KEY);
  const saved = stored[KEY] as SavedSettings | undefined;
  const settings = resolveSettings(saved);
  if (saved?.modelVersion !== LOCAL_MODEL_SETTINGS_VERSION || saved.localModel !== settings.localModel
    || saved.hidePosts !== settings.hidePosts || saved.showOverlay !== settings.showOverlay) {
    await saveSettings(settings);
  }
  return settings;
}
export async function saveSettings(settings: Settings): Promise<void> {
  await browser.storage.local.set({ [KEY]: { ...settings, modelVersion: LOCAL_MODEL_SETTINGS_VERSION } });
}
export function watchSettings(callback: (settings: Settings) => void): void {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEY]) {
      const value = changes[KEY].newValue as SavedSettings;
      callback(resolveSettings(value));
    }
  });
}
