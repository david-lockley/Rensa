import { browser } from 'wxt/browser';
import { THUMBNAIL_STATUS_KEY, type ThumbnailPage, type ThumbnailProgress } from '../../lib/thumbnail-types';
import type { Settings } from '../../lib/types';

export function mountResearchTools(settings: Settings, update: (patch: Partial<Settings>) => Promise<void>): void {
  const mount = document.createElement('div');
  mount.innerHTML = `
    <label class="row" for="queue-reviews"><span>Queue reviews for later checks</span><input id="queue-reviews" type="checkbox" role="switch" /></label>
    <p class="explain">Review buttons save photos without API calls when this is on. Run the local review worker to verify them. “Before you buy” still checks immediately.</p>
    <section class="capture">
      <button id="save-thumbnails" type="button">Save page thumbnails</button>
      <p class="explain">Save listing thumbnails currently loaded on this page, including cards below the screen. Downloads one ZIP with listing links. No AI checks.</p>
      <p id="capture-status" class="status" role="status"></p>
    </section>
    <details class="setup" id="setup"><summary>OpenAI API setup</summary>
      <label for="api-key">OpenAI API key</label>
      <div class="key-row"><input id="api-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…" /><button id="save-key" type="button">Save</button></div>
      <p>Your key is stored in this browser. “Before you buy” and immediate review checks send the selected image to OpenAI.</p>
    </details>
`;
  document.querySelector('#status')!.before(mount);
  const queueReviews = mount.querySelector<HTMLInputElement>('#queue-reviews')!;
  const key = mount.querySelector<HTMLInputElement>('#api-key')!;
  const status = document.querySelector<HTMLElement>('#status')!;
  queueReviews.checked = settings.queueReviews;
  key.value = settings.openaiApiKey;
  queueReviews.addEventListener('change', () => void update({ queueReviews: queueReviews.checked }));
  mount.querySelector('#save-key')!.addEventListener('click', async () => {
    await update({ openaiApiKey: key.value.trim() });
    status.textContent = key.value.trim() ? 'API key saved on this device.' : 'API key removed.';
  });

  const saveThumbnails = document.querySelector<HTMLButtonElement>('#save-thumbnails')!;
  const captureStatus = document.querySelector<HTMLElement>('#capture-status')!;
  function showCapture(progress?: ThumbnailProgress): void {
    if (!progress) return;
    saveThumbnails.disabled = progress.state === 'running';
    captureStatus.textContent = progress.message;
  }
  void browser.storage.local.get(THUMBNAIL_STATUS_KEY).then(value => showCapture(value[THUMBNAIL_STATUS_KEY] as ThumbnailProgress | undefined));
  browser.storage.onChanged.addListener(changes => {
    if (changes[THUMBNAIL_STATUS_KEY]) showCapture(changes[THUMBNAIL_STATUS_KEY].newValue as ThumbnailProgress);
  });
  saveThumbnails.addEventListener('click', async () => {
    saveThumbnails.disabled = true;
    captureStatus.textContent = 'Reading thumbnails from the current tab…';
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('Open a Vinted results page first.');
      let page: ThumbnailPage;
      try { page = await browser.tabs.sendMessage(tab.id, { type: 'RENSA_GET_PAGE_THUMBNAILS' }) as ThumbnailPage; }
      catch { throw new Error('Open a Vinted results page and refresh it after reloading Rensa.'); }
      const result = await browser.runtime.sendMessage({ type: 'RENSA_SAVE_PAGE_THUMBNAILS', page }) as { error?: string; started?: boolean };
      if (result?.error) throw new Error(result.error);
      captureStatus.textContent = 'Saving thumbnails… You can close this popup and reopen it to see progress.';
    } catch (error) {
      captureStatus.textContent = error instanceof Error ? error.message : 'Could not save thumbnails';
      saveThumbnails.disabled = false;
    }
  });
}
