import { browser } from 'wxt/browser';
import type { CheckRequest, CheckResponse, ReviewContext } from './types';

type Listing = { id: string; card: HTMLElement; image: HTMLImageElement; url: string };

/** Manual-only dataset collection, reachable even when the model hides a card. */
export function attachReviewControls(listing: Listing, prediction: () => ReviewContext['localPrediction']): void {
  const key = `${listing.id}:${listing.url}`;
  const existing = listing.card.querySelector<HTMLElement>('.rensa-review');
  if (existing?.dataset.reviewKey === key && existing.parentElement === listing.image.parentElement) return;
  existing?.remove();
  listing.card.classList.remove('rensa-review-reveal');
  const box = listing.image.parentElement;
  if (!box) return;
  box.classList.add('rensa-image-box');
  const root = document.createElement('div'); root.className = 'rensa-review'; root.dataset.reviewKey = key;
  // Controls can be descendants of Vinted's listing link. Never navigate on a review click.
  root.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
  root.addEventListener('pointerdown', event => event.stopPropagation());
  root.addEventListener('keydown', event => event.stopPropagation());
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'rensa-review-toggle';
  toggle.textContent = 'Review'; toggle.setAttribute('aria-expanded', 'false');
  toggle.title = 'Review a possible wrong flag or missed AI image';
  const panel = document.createElement('div'); panel.className = 'rensa-review-panel'; panel.hidden = true;
  panel.setAttribute('role', 'group'); panel.setAttribute('aria-label', 'Review this cover image');
  const explanation = document.createElement('p');
  explanation.textContent = 'How does this photo look? Save this cover and your assessment for the review dataset.';
  const actions = document.createElement('div'); actions.className = 'rensa-review-actions';
  const genuine = document.createElement('button'); genuine.type = 'button'; genuine.textContent = 'Looks genuine';
  const ai = document.createElement('button'); ai.type = 'button'; ai.textContent = 'Looks AI';
  actions.append(genuine, ai);
  const status = document.createElement('p'); status.className = 'rensa-review-status'; status.setAttribute('role', 'status');
  const close = document.createElement('button'); close.type = 'button'; close.className = 'rensa-review-close'; close.textContent = 'Close';
  const setOpen = (open: boolean) => {
    panel.hidden = !open; toggle.setAttribute('aria-expanded', String(open));
    listing.card.classList.toggle('rensa-review-reveal', open);
  };
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  close.addEventListener('click', () => setOpen(false));
  async function review(assessment: ReviewContext['assessment']): Promise<void> {
    if (genuine.disabled) return;
    genuine.disabled = ai.disabled = true;
    status.textContent = 'Saving review…';
    try {
      const checked = await browser.runtime.sendMessage({ type: 'RENSA_CHECK_IMAGE', detector: 'openai', mode: 'manual',
        imageUrl: listing.image.currentSrc || listing.image.src || listing.url, listingId: listing.id, listingUrl: new URL(`/items/${listing.id}`, location.origin).href,
        review: { assessment, localPrediction: prediction() },
      } satisfies CheckRequest) as CheckResponse;
      status.textContent = checked.reason || 'Review unavailable.';
      if (checked.signals?.synthid === 'not_detected') status.textContent += ' No detected watermark does not prove genuine.';
      if (checked.savedFiles?.length) toggle.textContent = 'Reviewed';
    } catch { status.textContent = 'Could not save this review. Check the extension and browser downloads.'; }
    finally { genuine.disabled = ai.disabled = false; }
  }
  genuine.addEventListener('click', () => void review('looks_genuine'));
  ai.addEventListener('click', () => void review('looks_ai'));
  panel.append(explanation, actions, status, close); root.append(toggle, panel); box.append(root);
}
