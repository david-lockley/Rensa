import { attachReviewControls } from '../lib/review-controls';
import { LOCAL_MODELS } from '../lib/detectors/local-models';
import { collectThumbnails } from '../lib/collect-thumbnails';
import { browser } from 'wxt/browser';
import { getSettings, watchSettings } from '../lib/settings';
import type { CheckRequest, CheckResponse } from '../lib/types';
import { VINTED_MATCHES } from '../lib/vinted';
import '../lib/styles/vinted.css';

type Listing = { id: string; card: HTMLElement; image: HTMLImageElement; url: string };
const ITEM_PATH = /\/items\/(\d+)/;

function listingFromAnchor(anchor: HTMLAnchorElement): Listing | null {
  const id = anchor.pathname.match(ITEM_PATH)?.[1];
  if (!id) return null;
  const card = anchor.closest<HTMLElement>('[data-testid="grid-item"]')
    || anchor.closest<HTMLElement>('[class*="new-item-box__container"]');
  const image = card?.querySelector<HTMLImageElement>('img[data-testid$="--image--img"], img');
  const url = image?.currentSrc || image?.src;
  return card && image && url ? { id, card, image, url } : null;
}

function onScreen(element: HTMLElement): boolean {
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight
    && rect.right > 0 && rect.left < innerWidth;
}

export default defineContentScript({
  matches: VINTED_MATCHES,
  runAt: 'document_idle',
  async main() {
    if (__RENSA_RESEARCH__) browser.runtime.onMessage.addListener(message => {
      if (message?.type === 'RENSA_GET_PAGE_THUMBNAILS') return Promise.resolve(collectThumbnails(document, location.href));
    });
    let settings = await getSettings();
    const listings = new Map<HTMLElement, Listing>();
    const observedImages = new WeakSet<HTMLImageElement>();
    const resultsById = new Map<string, CheckResponse>();
    const attemptedIds = new Set<string>();
    const checkingIds = new Set<string>();
    const visibleCards = new Set<HTMLElement>();
    const queuedCards = new Set<HTMLElement>();
    const queue: HTMLElement[] = [];
    let running = false;
    let detailPanel: HTMLElement | undefined;
    let detailId: string | undefined;

    function render(listing: Listing, result?: CheckResponse): void {
      const detected = settings.automaticChecks && (result?.score !== undefined
        ? result.score >= settings.modelThreshold : result?.verdict === 'detected');
      listing.card.classList.toggle('rensa-hidden', detected && settings.hidePosts);
      listing.card.querySelector('.rensa-overlay')?.remove();
      listing.card.classList.remove('rensa-marked');
      if (!detected || settings.hidePosts || !settings.showOverlay) return;
      const box = listing.image.parentElement;
      if (!box) return;
      box.classList.add('rensa-image-box');
      listing.card.classList.add('rensa-marked');
      const overlay = document.createElement('div');
      overlay.className = 'rensa-overlay';
      overlay.setAttribute('aria-label', 'Possible AI image found');
      const label = document.createElement('span');
      label.textContent = 'Possible AI';
      overlay.append(label);
      box.append(overlay);
    }

    async function runQueue(): Promise<void> {
      if (running || document.hidden || !settings.automaticChecks || ITEM_PATH.test(location.pathname)) return;
      running = true;
      try {
        while (queue.length && !document.hidden && settings.automaticChecks && !ITEM_PATH.test(location.pathname)) {
          const card = queue.shift()!;
          queuedCards.delete(card);
          const listing = listings.get(card);
          if (!listing || !card.isConnected || !visibleCards.has(card) || !onScreen(card)
            || attemptedIds.has(listing.id) || checkingIds.has(listing.id)) continue;
          attemptedIds.add(listing.id);
          checkingIds.add(listing.id);
          const checkedModel = settings.localModel;
          try {
            const result = await browser.runtime.sendMessage({
              type: 'RENSA_CHECK_IMAGE', imageUrl: listing.url, listingId: listing.id,
              detector: 'local', mode: 'automatic',
            } satisfies CheckRequest) as CheckResponse;
            if (settings.localModel === checkedModel && result.verdict !== 'unknown') {
              resultsById.set(listing.id, result);
              for (const other of listings.values()) {
                if (other.id === listing.id && other.url === result.checkedImageUrl && other.card.isConnected) render(other, result);
              }
            }
          } catch {
            // An automatic check is attempted once per listing in this tab.
          } finally {
            checkingIds.delete(listing.id);
            // Yield to page rendering without a fixed per-card throttle.
            await new Promise(resolve => setTimeout(resolve, 0));
          }
        }
      } finally {
        running = false;
      }
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) void runQueue();
    });

    const visibility = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const card = entry.target as HTMLElement;
        if (entry.isIntersecting && onScreen(card)) {
          visibleCards.add(card);
          const listing = listings.get(card);
          if (settings.automaticChecks && !ITEM_PATH.test(location.pathname)
            && listing && !attemptedIds.has(listing.id) && !queuedCards.has(card)) {
            queuedCards.add(card);
            queue.push(card);
          }
        } else {
          visibleCards.delete(card);
          queuedCards.delete(card);
        }
      }
      void runQueue();
    }, { rootMargin: '0px', threshold: 0 });

    function register(anchor: HTMLAnchorElement): void {
      const listing = listingFromAnchor(anchor);
      if (!listing) return;
      if (!observedImages.has(listing.image)) {
        observedImages.add(listing.image);
        listing.image.addEventListener('load', () => {
          const current = listing.image.closest<HTMLAnchorElement>('a[href*="/items/"]')
            || listing.card.querySelector<HTMLAnchorElement>('a[href*="/items/"]');
          if (current) register(current);
        });
      }
      if (!listing.image.complete || !listing.image.naturalWidth) return;
      const old = listings.get(listing.card);
      if (old?.id === listing.id && old.url !== listing.url) {
        resultsById.delete(listing.id); attemptedIds.delete(listing.id);
      }
      if (__RENSA_RESEARCH__) attachReviewControls(listing, () => ({
        model: settings.localModel, version: LOCAL_MODELS[settings.localModel]!.version,
        score: resultsById.get(listing.id)?.checkedImageUrl === (listing.image.currentSrc || listing.image.src)
          ? resultsById.get(listing.id)?.score : undefined,
        threshold: settings.modelThreshold, imageUrl: listing.url,
      }));
      if (old?.id === listing.id && old.url === listing.url && old.image === listing.image) return;
      listings.set(listing.card, listing);
      const result = resultsById.get(listing.id);
      render(listing, result?.checkedImageUrl === listing.url ? result : undefined);
      if (result?.checkedImageUrl !== listing.url) {
        visibility.observe(listing.card);
        if (settings.automaticChecks && visibleCards.has(listing.card)
          && !attemptedIds.has(listing.id) && !queuedCards.has(listing.card)) {
          queuedCards.add(listing.card);
          queue.push(listing.card);
          void runQueue();
        }
      }
    }

    function scanNode(node: Node): void {
      if (!(node instanceof Element)) return;
      if (node instanceof HTMLAnchorElement) register(node);
      node.querySelectorAll<HTMLAnchorElement>('a[href*="/items/"]').forEach(register);
      const anchor = node.closest<HTMLAnchorElement>('a[href*="/items/"]');
      if (anchor) register(anchor);
      const card = node.closest<HTMLElement>('[data-testid="grid-item"], [class*="new-item-box__container"]');
      const cardAnchor = card?.querySelector<HTMLAnchorElement>('a[href*="/items/"]');
      if (cardAnchor) register(cardAnchor);
    }

    function detailCover(): string | undefined {
      const image = document.querySelector<HTMLImageElement>('img[data-testid="item-photo-1--img"]');
      return image?.currentSrc || image?.src || undefined;
    }

    function removePanel(): void {
      detailPanel?.remove();
      detailPanel = undefined;
      detailId = undefined;
    }

    function ensureDetailPanel(): void {
      const id = location.pathname.match(ITEM_PATH)?.[1];
      if (!id) { removePanel(); return; }
      if (detailPanel?.isConnected && detailId === id) {
        const buy = document.querySelector<HTMLElement>('[data-testid="item-buy-button"], [data-testid*="buy-button"]');
        if (buy?.parentElement && detailPanel.nextElementSibling !== buy) {
          buy.parentElement.insertBefore(detailPanel, buy);
        }
        return;
      }
      if (!detailCover()) return;
      removePanel();
      const panel = document.createElement('section');
      panel.className = 'rensa-before-buy';
      const heading = document.createElement('button');
      heading.type = 'button';
      heading.className = 'rensa-before-buy-heading';
      heading.textContent = 'Before you buy';
      heading.setAttribute('aria-expanded', 'false');
      const body = document.createElement('div');
      body.className = 'rensa-before-buy-body';
      body.hidden = true;
      const explanation = document.createElement('p');
      explanation.textContent = 'Check this cover with OpenAI. Positive images and verification results are saved in Downloads/Rensa/OpenAI-positive.';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'rensa-before-buy-check';
      button.textContent = 'Check cover with OpenAI';
      const result = document.createElement('p');
      result.className = 'rensa-before-buy-result';
      result.setAttribute('role', 'status');
      body.append(explanation, button, result);
      panel.append(heading, body);
      heading.addEventListener('click', () => {
        body.hidden = !body.hidden;
        heading.setAttribute('aria-expanded', String(!body.hidden));
      });
      button.addEventListener('click', async () => {
        const cover = detailCover();
        if (!cover) { result.textContent = 'Cover image is unavailable.'; return; }
        if (!(await getSettings()).openaiApiKey) {
          result.textContent = 'Add an OpenAI API key in the Rensa popup first.';
          return;
        }
        button.disabled = true;
        result.textContent = 'Checking this cover…';
        try {
          const checked = await browser.runtime.sendMessage({
            type: 'RENSA_CHECK_IMAGE', imageUrl: cover,
            listingId: id, listingUrl: location.origin + location.pathname,
            detector: 'openai', mode: 'manual',
          } satisfies CheckRequest) as CheckResponse;
          result.textContent = checked.verdict === 'detected' ? checked.reason || 'OpenAI provenance signal detected.'
            : checked.verdict === 'not_detected' ? 'No supported OpenAI signal found. This does not prove the image is genuine.'
            : checked.reason || 'Check unavailable.';
        } catch {
          result.textContent = 'Check failed. Try again later.';
        } finally {
          button.disabled = false;
        }
      });
      const buy = document.querySelector<HTMLElement>('[data-testid="item-buy-button"], [data-testid*="buy-button"]');
      const mount = buy?.parentElement || document.querySelector('main');
      if (!mount) return;
      if (buy?.parentElement) mount.insertBefore(panel, buy);
      else mount.prepend(panel);
      detailPanel = panel;
      detailId = id;
    }

    function cleanup(): void {
      for (const [card] of listings) {
        if (card.isConnected) continue;
        visibility.unobserve(card);
        visibleCards.delete(card);
        queuedCards.delete(card);
        listings.delete(card);
      }
    }

    scanNode(document.documentElement);
    if (__RENSA_RESEARCH__) ensureDetailPanel();
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          scanNode(record.target);
        } else {
          record.addedNodes.forEach(scanNode);
        }
      }
      cleanup();
      if (__RENSA_RESEARCH__) ensureDetailPanel();
    });
    observer.observe(document.documentElement, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'srcset', 'href'],
    });

    watchSettings(next => {
      const changedModel = next.localModel !== settings.localModel;
      const wasAutomatic = settings.automaticChecks;
      if (changedModel) {
        queue.length = 0; queuedCards.clear();
        resultsById.clear(); attemptedIds.clear();
        for (const listing of listings.values()) {
          listing.card.classList.remove('rensa-hidden', 'rensa-marked');
          listing.card.querySelector('.rensa-overlay')?.remove();
        }
      }
      settings = next;
      for (const listing of listings.values()) {
        const result = resultsById.get(listing.id);
        render(listing, result?.checkedImageUrl === listing.url ? result : undefined);
      }
      if (!settings.automaticChecks) {
        queue.length = 0;
        queuedCards.clear();
      } else if (!wasAutomatic || changedModel) {
        for (const card of visibleCards) {
          const listing = listings.get(card);
          if (listing && !attemptedIds.has(listing.id)) { queuedCards.add(card); queue.push(card); }
        }
        void runQueue();
      }
    });
  },
});
