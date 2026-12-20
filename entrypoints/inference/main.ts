import { browser } from 'wxt/browser';
import type { LocalModel } from '../../lib/types';
import { checkLocalModel } from '../../lib/detectors/local-model';

type InferenceMessage = {
  type: 'RENSA_OFFSCREEN_CHECK_IMAGE';
  imageUrl: string;
  threshold: number;
  model: LocalModel;
};

browser.runtime.onMessage.addListener((message: InferenceMessage) => {
  if (message?.type !== 'RENSA_OFFSCREEN_CHECK_IMAGE'
    || typeof message.imageUrl !== 'string'
    || typeof message.threshold !== 'number') return;
  return checkLocalModel(message.imageUrl, message.threshold, message.model);
});
