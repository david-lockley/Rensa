import type { Thumbnail, ThumbnailPage } from './thumbnail-types';

export function isVintedImage(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && /(^|\.)vinted\.net$/.test(url.hostname) && !url.username && !url.password; }
  catch { return false; }
}

/** One user-triggered DOM snapshot. Includes offscreen cards, without scrolling or opening listings. */
export function collectThumbnails(doc: Document, pageUrl: string): ThumbnailPage {
  const items = new Map<string, Thumbnail>();
  for (const anchor of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/items/"]')) {
    const listingId = anchor.pathname.match(/^\/items\/(\d+)(?:-|\/|$)/)?.[1];
    if (!listingId || items.has(listingId) || anchor.origin !== new URL(pageUrl).origin) continue;
    const card = anchor.closest('[data-testid="grid-item"], [class*="new-item-box__container"]');
    const image = (card || anchor).querySelector<HTMLImageElement>('img[data-testid$="--image--img"], img');
    if (!image) continue;
    const imageUrl = [image.currentSrc, image.src, image.getAttribute('data-src') || ''].find(isVintedImage);
    if (!imageUrl) continue;
    items.set(listingId, { listingId, listingUrl: anchor.origin + anchor.pathname, imageUrl, title: (image.alt || anchor.title || '').slice(0, 1000) });
  }
  return { pageUrl, items: [...items.values()] };
}
