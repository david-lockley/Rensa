import { browser } from 'wxt/browser';
import { downloadBytes } from './downloads';

type Capture = { imageUrl: string; listingId?: string; listingUrl?: string; requestId?: string; verification: unknown };

/** Archive the exact bytes sent to the verifier, alongside the unmodified response. */
export async function savePositive(image: Blob, capture: Capture): Promise<string[]> {
  const bytes = new Uint8Array(await image.arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const sha256 = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  const extension = ({ 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' } as Record<string, string>)[image.type];
  if (!extension) throw new Error(`Cannot archive image type ${image.type}`);
  const prefix = `Rensa/OpenAI-positive/${sha256}`;
  const files = [`${prefix}.${extension}`, `${prefix}.json`];
  const storageKey = `rensaCapture:${sha256}`;
  const previous = (await browser.storage.local.get(storageKey))[storageKey] as { ids?: number[] } | undefined;
  if (previous?.ids?.length === 2) {
    const existing = await Promise.all(previous.ids.map(id => browser.downloads.search({ id })));
    if (existing.every(items => items[0]?.state === 'complete' && items[0]?.exists)) return files;
  }
  const metadata = {
    schemaVersion: 1, checkedAt: new Date().toISOString(), sha256,
    imageFile: files[0]!.split('/').pop(), mimeType: image.type, size: image.size,
    imageUrl: capture.imageUrl, listingId: capture.listingId, listingUrl: capture.listingUrl,
    requestId: capture.requestId, verification: capture.verification,
    note: 'Official OpenAI provenance positive. Inspect the individual SynthID and C2PA outcomes; a C2PA-only positive is not a confirmed SynthID label.',
  };
  const imageId = await downloadBytes(bytes, image.type, files[0]!);
  const metadataId = await downloadBytes(new TextEncoder().encode(JSON.stringify(metadata, null, 2)), 'application/json', files[1]!);
  await browser.storage.local.set({ [storageKey]: { ids: [imageId, metadataId] } });
  return files;
}
