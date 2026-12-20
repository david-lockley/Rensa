import { browser } from 'wxt/browser';
import { downloadBytes } from './downloads';
import type { ReviewContext, VerificationSignals } from './types';

export interface ReviewCapture {
  imageUrl: string;
  listingId?: string;
  listingUrl?: string;
  requestId?: string;
  review: ReviewContext;
  verification?: unknown;
  signals?: VerificationSignals;
  verificationStatus: 'verified' | 'pending' | 'failed';
  reason?: string;
  checkedAt?: string;
}

/** Save both verifier outcomes and pending reviews. No inferred genuine labels. */
export async function saveReview(image: Blob, sha256: string, capture: ReviewCapture): Promise<string[]> {
  const extension = ({ 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif' } as Record<string, string>)[image.type];
  if (!extension) throw new Error('Unsupported review image type');
  const prefix = `Rensa/Reviews/${sha256}`;
  const files = [`${prefix}.${extension}`, `${prefix}.json`];
  const storageKey = `rensaReview:${sha256}`;
  type Event = ReviewCapture & { recordedAt: string; suspectedError: string };
  type Metadata = { schemaVersion: number; recordType: string; sha256: string; imageFile: string; mimeType: string; size: number; reviews: Event[]; note: string };
  const previous = (await browser.storage.local.get(storageKey))[storageKey] as { imageId?: number; metadataId?: number; metadata?: Metadata } | undefined;
  const local = capture.review.localPrediction;
  const suspectedError = !local || local.score === undefined ? 'unscored'
    : capture.review.assessment === 'looks_genuine' && local.score >= local.threshold ? 'suspected_false_positive'
      : capture.review.assessment === 'looks_ai' && local.score < local.threshold ? 'suspected_false_negative' : 'agreement';
  const event: Event = { ...capture, recordedAt: new Date().toISOString(), suspectedError };
  const signature = (value: ReviewCapture) => JSON.stringify([value.imageUrl, value.listingId, value.review, value.verificationStatus, value.signals, value.requestId]);
  const reviews = [...(previous?.metadata?.reviews || [])];
  const repeated = reviews.some(value => signature(value) === signature(event));
  if (!repeated) reviews.push(event);
  const metadata: Metadata = {
    schemaVersion: 1, recordType: 'rensa-model-review', sha256,
    imageFile: files[0]!.split('/').pop()!, mimeType: image.type, size: image.size, reviews,
    note: 'Human assessments, model predictions and official verification are separate evidence. SynthID not_detected does not prove genuine or watermark-free. Pending/failed checks are unlabelled. Keep all reviews/derivatives of one image in one training/evaluation group. User-selected hard examples are not a representative accuracy evaluation.',
  };
  let imageId = previous?.imageId;
  const imageExists = imageId !== undefined && (await browser.downloads.search({ id: imageId }))[0]?.exists;
  if (!imageExists) imageId = await downloadBytes(new Uint8Array(await image.arrayBuffer()), image.type, files[0]!);
  const metadataExists = previous?.metadataId !== undefined && (await browser.downloads.search({ id: previous.metadataId }))[0]?.exists;
  if (repeated && imageExists && metadataExists) return files;
  // Persist image progress before the sidecar download so a failed save can resume.
  await browser.storage.local.set({ [storageKey]: { imageId, metadata: previous?.metadata } });
  const metadataId = await downloadBytes(new TextEncoder().encode(JSON.stringify(metadata, null, 2)), 'application/json', files[1]!);
  await browser.storage.local.set({ [storageKey]: { imageId, metadataId, metadata } });
  return files;
}
