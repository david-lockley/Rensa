import { browser } from 'wxt/browser';
import { downloadBytes } from './downloads';
import { isVintedImage } from './collect-thumbnails';
import { VINTED_MATCHES } from './vinted';
import { createZip, type ZipEntry } from './zip';
import { THUMBNAIL_STATUS_KEY, type ThumbnailPage, type ThumbnailProgress } from './thumbnail-types';

function vintedPage(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && VINTED_MATCHES.some(pattern => { const host = pattern.split('*.')[1]!.split('/')[0]!; return url.hostname === host || url.hostname.endsWith('.' + host); }); }
  catch { return false; }
}
function imageFormat(b: Uint8Array): string | undefined {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x89 && String.fromCharCode(...b.slice(1, 4)) === 'PNG') return 'png';
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'webp';
  if (['GIF87a', 'GIF89a'].includes(String.fromCharCode(...b.slice(0, 6)))) return 'gif';
}
function validate(page: ThumbnailPage): void {
  if (!vintedPage(page?.pageUrl) || !Array.isArray(page.items) || !page.items.length) throw new Error('No Vinted thumbnails found. Refresh the Vinted tab and try again.');
  if (page.items.length > 500) throw new Error('More than 500 thumbnails are loaded. Reload the page and collect smaller batches.');
  for (const item of page.items) {
    if (!/^\d+$/.test(item.listingId) || !isVintedImage(item.imageUrl) || !vintedPage(item.listingUrl)
      || new URL(item.listingUrl).origin !== new URL(page.pageUrl).origin
      || !new URL(item.listingUrl).pathname.match(new RegExp(`^/items/${item.listingId}(?:-|/|$)`))) throw new Error('Invalid Vinted thumbnail source');
  }
}

export function registerThumbnailCapture(): void {
  let running = false;
  const ready = browser.storage.local.get(THUMBNAIL_STATUS_KEY).then(async value => {
    const previous = value[THUMBNAIL_STATUS_KEY] as ThumbnailProgress | undefined;
    if (previous?.state === 'running') await browser.storage.local.set({ [THUMBNAIL_STATUS_KEY]: { ...previous, state: 'error', message: 'Previous collection was interrupted. Save the page again.' } });
  });
  browser.runtime.onMessage.addListener((message, sender) => {
    if (message?.type !== 'RENSA_SAVE_PAGE_THUMBNAILS' || sender.id !== browser.runtime.id) return;
    return ready.then(() => {
      if (running) return { error: 'A thumbnail collection is already running. Reopen the popup to see progress.' };
      try { validate(message.page); } catch (error) { return { error: error instanceof Error ? error.message : 'Invalid collection' }; }
      running = true;
      void saveThumbnails(message.page as ThumbnailPage).catch(async error => {
        const previous = (await browser.storage.local.get(THUMBNAIL_STATUS_KEY))[THUMBNAIL_STATUS_KEY] as ThumbnailProgress;
        await browser.storage.local.set({ [THUMBNAIL_STATUS_KEY]: { ...previous, state: 'error', message: error instanceof Error ? error.message : 'Thumbnail collection failed' } });
      }).finally(() => { running = false; });
      return { started: true };
    });
  });
}

async function saveThumbnails(page: ThumbnailPage): Promise<void> {
  const startedAt = new Date().toISOString();
  const items = [...new Map(page.items.map(item => [item.listingId, item])).values()];
  const progress: ThumbnailProgress = { state: 'running', total: items.length, processed: 0, saved: 0, failed: 0, startedAt, message: 'Starting thumbnail collection…' };
  const publish = () => browser.storage.local.set({ [THUMBNAIL_STATUS_KEY]: { ...progress } });
  await publish();
  const files: ZipEntry[] = []; const byHash = new Map<string, string>();
  const records: Record<string, unknown>[] = []; let totalBytes = 0; let stopReason: string | undefined;
  for (const item of items) {
    if (stopReason) { records.push({ ...item, status: 'not_attempted', reason: stopReason, label: 'unreviewed', synthidStatus: 'not_checked' }); continue; }
    try {
      const response = await fetch(item.imageUrl, { credentials: 'omit', signal: AbortSignal.timeout(20_000) });
      if (response.status === 429) { stopReason = 'Vinted rate-limited image downloads; no automatic retries were made.'; throw new Error(stopReason); }
      if (!response.ok) throw new Error(`Image download failed (HTTP ${response.status})`);
      if (!isVintedImage(response.url || item.imageUrl)) throw new Error('Image redirected outside Vinted');
      const blob = await response.blob();
      if (blob.size > 20_000_000) throw new Error('Image exceeds the 20 MB limit');
      const bytes = new Uint8Array(await blob.arrayBuffer()); const format = imageFormat(bytes);
      if (!format) throw new Error('Unsupported image bytes');
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const sha256 = Array.from(digest, v => v.toString(16).padStart(2, '0')).join('');
      let imageFile = byHash.get(sha256);
      if (!imageFile) {
        if (totalBytes + bytes.length > 128_000_000) { stopReason = 'Collection reached the 128 MB archive limit. Collected images are preserved.'; throw new Error(stopReason); }
        imageFile = `images/${sha256}.${format}`; byHash.set(sha256, imageFile); files.push({ name: imageFile, bytes }); totalBytes += bytes.length;
      }
      records.push({ ...item, status: 'saved', imageFile, sha256, bytes: bytes.length, format, capturedAt: new Date().toISOString(), label: 'unreviewed', synthidStatus: 'not_checked' });
      progress.saved++;
    } catch (error) {
      progress.failed++; records.push({ ...item, status: 'failed', reason: error instanceof Error ? error.message : 'Download failed', label: 'unreviewed', synthidStatus: 'not_checked' });
    }
    progress.processed++;
    progress.message = `Saving thumbnails: ${progress.processed}/${progress.total} processed · ${progress.saved} saved`;
    await publish();
    if (!stopReason && progress.processed < items.length) await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!files.length) throw new Error(stopReason || 'No thumbnail images could be downloaded. Refresh Vinted and try again.');
  const manifest = { schemaVersion: 1, collection: 'vinted-page-thumbnails', pageUrl: page.pageUrl, startedAt, finishedAt: new Date().toISOString(), uniqueImages: files.length, listingCount: items.length, stopReason, note: 'Original served thumbnail bytes; no resizing or conversion. All images unreviewed. No OpenAI or other verification calls were made.', items: records };
  files.push({ name: 'manifest.json', bytes: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) });
  progress.message = 'Preparing thumbnail ZIP…'; await publish();
  const archive = `Rensa/Thumbnails/${startedAt.replace(/[:.]/g, '-')}-${crypto.randomUUID().slice(0, 8)}.zip`;
  await downloadBytes(createZip(files), 'application/zip', archive);
  Object.assign(progress, { state: 'complete', archive, message: `Saved ${byHash.size} unique thumbnails to Downloads/${archive}.${stopReason ? ' ' + stopReason : ''}${progress.failed ? ` ${progress.failed} failed; details in manifest.json.` : ''}` });
  await publish();
}
