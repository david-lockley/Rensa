import { browser } from 'wxt/browser';
import { savePositive } from '../save-positive';
import { saveReview } from '../save-review';
import type { CheckResponse, OpenAICaptureContext, VerificationSignals } from '../types';

type Signal = { type: string; outcome: string };
type ProvenanceResponse = { results?: Signal[] };
type Verified = { response: ProvenanceResponse; requestId?: string; checkedAt: string };
const VERIFIED_TTL = 7 * 24 * 60 * 60_000;

function redact(value: unknown, key: string): unknown {
  if (typeof value === 'string') return key ? value.split(key).join('[REDACTED]') : value;
  if (Array.isArray(value)) return value.map(item => redact(item, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([name]) => !['authorization', 'api_key', 'apikey'].includes(name.toLowerCase()))
    .map(([name, item]) => [name, redact(item, key)]));
  return value;
}

function signalsOf(response: ProvenanceResponse): VerificationSignals | undefined {
  if (!Array.isArray(response.results)) return;
  const result: VerificationSignals = { synthid: 'not_returned', c2pa: 'not_returned' };
  for (const signal of response.results) {
    if ((signal.type === 'synthid' || signal.type === 'c2pa') && (signal.outcome === 'detected' || signal.outcome === 'not_detected')) {
      if (result[signal.type] !== 'not_returned') return;
      result[signal.type] = signal.outcome;
    }
  }
  return result.synthid === 'not_returned' ? undefined : result;
}

function failed(response: Response, error: { error?: { code?: string; message?: string } } | null): CheckResponse {
  const rawCode = error?.error?.code;
  const code = typeof rawCode === 'string' && /^[a-z0-9_-]{1,100}$/i.test(rawCode) ? rawCode : 'unspecified';
  const requestId = response.headers.get('x-request-id') || undefined;
  if (response.status === 429 && !['insufficient_quota', 'credit_balance_exhausted', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_usage_limit_exceeded'].includes(code)) {
    const header = response.headers.get('Retry-After');
    const seconds = header && /^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : NaN;
    const date = header && !Number.isFinite(seconds) ? Date.parse(header) - Date.now() : NaN;
    const message = error?.error?.message?.match(/\btry again after\s+(\d+(?:\.\d+)?)\s+seconds?\b/i);
    const delays = [seconds, date, message ? Number(message[1]) * 1000 : NaN].filter(Number.isFinite);
    const retryAfterMs = Math.max(1_000, delays.length ? Math.max(...delays) : 10 * 60_000);
    return { verdict: 'unknown', requestId, retryAfterMs, reason: `OpenAI rate limit reached (${code}). Retry after at least ${Math.ceil(retryAfterMs / 1000)} seconds` };
  }
  return { verdict: 'unknown', requestId, reason: response.status === 401 ? 'OpenAI API key was rejected'
    : response.status === 404 ? 'API endpoint is not available to this account'
      : `OpenAI rejected the check (HTTP ${response.status}: ${code})` };
}

/** One manual check, cached by exact uploaded bytes; reviews retain all outcomes. */
export async function checkOpenAI(imageUrl: string, apiKey: string, context: OpenAICaptureContext = {}): Promise<CheckResponse> {
  const url = new URL(imageUrl);
  if (url.protocol !== 'https:' || !/(^|\.)vinted\.net$/.test(url.hostname)) return { verdict: 'unknown', reason: 'Unsupported image host' };
  const imageResponse = await fetch(url.toString(), { credentials: 'omit' });
  if (!imageResponse.ok) return { verdict: 'unknown', reason: `Image download failed (${imageResponse.status})` };
  const image = await imageResponse.blob();
  if (!image.type.startsWith('image/') || image.size > 20_000_000) return { verdict: 'unknown', reason: 'Unsupported image' };
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await image.arrayBuffer()));
  const sha256 = Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
  const cacheKey = `rensaVerifiedBytes:${sha256}`;
  let verified = (await browser.storage.local.get(cacheKey))[cacheKey] as Verified | undefined;
  if (verified && (!signalsOf(verified.response) || !Number.isFinite(Date.parse(verified.checkedAt)) || Date.now() - Date.parse(verified.checkedAt) > VERIFIED_TTL)) verified = undefined;
  let checked: CheckResponse = { verdict: 'unknown', verificationStatus: 'pending', imageSha256: sha256 };
  if (!verified && (!apiKey || context.verificationSkip)) {
    checked.reason = context.verificationSkip?.reason || 'Add an OpenAI API key in Rensa to verify this saved image';
    checked.retryAfterMs = context.verificationSkip?.retryAfterMs;
  } else if (!verified) {
    const nextKey = 'rensaOpenAINextRequestAt';
    const next = Number((await browser.storage.local.get(nextKey))[nextKey]) || 0;
    if (Date.now() < next) {
      checked.reason = `OpenAI requests are spaced one minute apart; next check in ${Math.ceil((next - Date.now()) / 1000)} seconds`;
      checked.retryAfterMs = next - Date.now();
    } else {
      await browser.storage.local.set({ [nextKey]: Date.now() + 60_000 });
      const body = new FormData(); body.append('file', image, `vinted-cover.${image.type.split('/')[1] || 'jpg'}`);
      try {
        const response = await fetch('https://api.openai.com/v1/content_provenance_checks', {
          method: 'POST', headers: { Authorization: `Bearer ${apiKey}` }, body,
        });
        if (!response.ok) checked = { ...checked, ...failed(response, redact(await response.json().catch(() => null), apiKey) as Parameters<typeof failed>[1]), verificationStatus: 'failed' };
        else {
          const result = redact(await response.json(), apiKey) as ProvenanceResponse;
          if (!signalsOf(result)) checked = { ...checked, verificationStatus: 'failed', reason: 'Invalid verifier response; no label assigned' };
          else {
            verified = { response: result, requestId: response.headers.get('x-request-id') || undefined, checkedAt: new Date().toISOString() };
            await browser.storage.local.set({ [cacheKey]: verified });
          }
        }
      } catch { checked = { ...checked, verificationStatus: 'failed', reason: 'OpenAI check failed; no automatic retry or label assigned' }; }
    }
  }
  if (verified) {
    const signals = signalsOf(verified.response)!;
    checked = { ...checked, verdict: signals.synthid === 'detected' || signals.c2pa === 'detected' ? 'detected' : 'not_detected',
      requestId: verified.requestId, signals, verificationStatus: 'verified',
      reason: `SynthID: ${signals.synthid.replaceAll('_', ' ')}; Content Credentials: ${signals.c2pa.replaceAll('_', ' ')}` };
  }
  if (context.review) {
    try {
      checked.savedFiles = await saveReview(image, sha256, {
        imageUrl, listingId: context.listingId, listingUrl: context.listingUrl, review: context.review,
        requestId: checked.requestId, verification: verified?.response, signals: checked.signals,
        verificationStatus: checked.verificationStatus!, checkedAt: verified?.checkedAt, reason: checked.reason,
      });
      checked.reason = checked.verificationStatus === 'verified'
        ? `${checked.reason}. Review saved to Downloads/Rensa/Reviews.`
        : `Saved for later verification. ${checked.reason || 'Check unavailable'}.`;
    } catch { checked.archiveError = 'Could not save review; check browser downloads'; checked.reason = `${checked.reason || 'Check unavailable'}. ${checked.archiveError}.`; }
  } else if (verified && checked.verdict === 'detected') {
    try {
      checked.savedFiles = await savePositive(image, { imageUrl, listingId: context.listingId, listingUrl: context.listingUrl, requestId: checked.requestId, verification: verified.response });
      checked.reason += '. Image and verification saved to Downloads/Rensa/OpenAI-positive.';
    } catch { checked.archiveError = 'Could not save files; check browser downloads'; checked.reason += `. ${checked.archiveError}.`; }
  }
  return checked;
}
