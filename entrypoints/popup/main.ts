import { getSettings, saveSettings } from '../../lib/settings';
import { IS_PREVIEW, LOCAL_MODELS } from '../../lib/detectors/local-models';
import type { LocalModel, Settings } from '../../lib/types';

const controls = document.querySelector<HTMLFieldSetElement>('#controls')!;
const automatic = document.querySelector<HTMLInputElement>('#automatic')!;
const action = document.querySelector<HTMLSelectElement>('#action')!;
const threshold = document.querySelector<HTMLInputElement>('#threshold')!;
const thresholdValue = document.querySelector<HTMLOutputElement>('#threshold-value')!;
const thresholdSummary = document.querySelector<HTMLElement>('#threshold-summary')!;
const status = document.querySelector<HTMLElement>('#status')!;

function updateThresholdLabel(): void {
  const percentage = `${(Number(threshold.value) * 100).toFixed(1)}%`;
  thresholdValue.value = percentage;
  thresholdSummary.textContent = percentage;
}

document.querySelector('#close')!.addEventListener('click', () => window.close());

void getSettings().then(async initial => {
  let settings = initial;
  let saving = Promise.resolve();
  function update(patch: Partial<Settings>): Promise<void> {
    settings = { ...settings, ...patch };
    const snapshot = settings;
    saving = saving.catch(() => {}).then(() => saveSettings(snapshot));
    void saving.catch(() => { status.textContent = 'Could not save settings.'; });
    return saving;
  }
  automatic.checked = settings.automaticChecks;
  action.value = settings.hidePosts ? 'hide' : 'mark';
  threshold.value = String(settings.modelThreshold);
  updateThresholdLabel();
  automatic.addEventListener('change', () => { void update({ automaticChecks: automatic.checked }); });
  action.addEventListener('change', () => { void update({ hidePosts: action.value === 'hide', showOverlay: action.value === 'mark' }); });
  const reset = document.querySelector<HTMLButtonElement>('#reset-threshold')!;
  reset.addEventListener('click', () => {
    const modelThreshold = LOCAL_MODELS[settings.localModel]!.defaultThreshold;
    threshold.value = String(modelThreshold);
    updateThresholdLabel();
    void update({ modelThreshold });
  });
  threshold.addEventListener('input', updateThresholdLabel);
  threshold.addEventListener('change', () => { void update({ modelThreshold: Number(threshold.value) }); });
  controls.disabled = false;

  if (__RENSA_RESEARCH__ || IS_PREVIEW) {
    const localModel = document.querySelector<HTMLSelectElement>('#local-model')!;
    for (const [id, definition] of Object.entries(LOCAL_MODELS)) {
      localModel.add(new Option(definition.label, id));
    }
    localModel.value = settings.localModel;
    document.querySelector<HTMLElement>('#model-row')!.hidden = false;
    localModel.addEventListener('change', () => {
      const selected = localModel.value as LocalModel;
      const modelThreshold = LOCAL_MODELS[selected]!.defaultThreshold;
      threshold.value = String(modelThreshold);
      updateThresholdLabel();
      void update({ localModel: selected, modelThreshold });
    });
  }
  if (__RENSA_RESEARCH__) {
    const { mountResearchTools } = await import('./research-tools');
    mountResearchTools(settings, update);
  }
}).catch(() => { status.textContent = 'Could not load settings.'; });
