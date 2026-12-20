import { DEFAULT_LOCAL_MODEL, DEFAULT_LOCAL_THRESHOLD } from './detectors/local-models';
import type { LocalModel } from './detectors/local-models';
export type { LocalModel } from './detectors/local-models';
export type DetectorId = 'openai' | 'local';
export type Verdict = 'detected' | 'not_detected' | 'unknown';

export interface Settings {
  hidePosts: boolean;
  showOverlay: boolean;
  automaticChecks: boolean;
  queueReviews: boolean;
  modelThreshold: number;
  localModel: LocalModel;
  openaiApiKey: string;
}

export const DEFAULT_SETTINGS: Settings = {
  hidePosts: true,
  showOverlay: false,
  automaticChecks: !__RENSA_RESEARCH__,
  queueReviews: true,
  modelThreshold: DEFAULT_LOCAL_THRESHOLD,
  localModel: DEFAULT_LOCAL_MODEL,
  openaiApiKey: '',
};

export type VerificationSignals = { synthid: 'detected' | 'not_detected' | 'not_returned'; c2pa: 'detected' | 'not_detected' | 'not_returned' };
export type ReviewContext = {
  assessment: 'looks_genuine' | 'looks_ai';
  localPrediction?: { model: LocalModel; version: string; score?: number; threshold: number; imageUrl: string };
};
export type OpenAICaptureContext = {
  listingId?: string; listingUrl?: string; review?: ReviewContext;
  verificationSkip?: { reason: string; retryAfterMs?: number };
};

export type CheckRequest = { type: 'RENSA_CHECK_IMAGE'; imageUrl: string; listingId?: string; listingUrl?: string; detector: DetectorId; mode: 'manual' | 'automatic'; review?: ReviewContext };
export type CheckResponse = { verdict: Verdict; reason?: string; retryAfterMs?: number; requestId?: string; source?: DetectorId; score?: number; savedFiles?: string[]; archiveError?: string; signals?: VerificationSignals; verificationStatus?: 'verified' | 'pending' | 'failed'; imageSha256?: string; checkedImageUrl?: string };
