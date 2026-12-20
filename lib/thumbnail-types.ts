export const THUMBNAIL_STATUS_KEY = 'rensaThumbnailCaptureV1';
export type Thumbnail = { listingId: string; listingUrl: string; imageUrl: string; title: string };
export type ThumbnailPage = { pageUrl: string; items: Thumbnail[] };
export type ThumbnailProgress = {
  state: 'running' | 'complete' | 'error'; total: number; processed: number; saved: number;
  failed: number; message: string; archive?: string; startedAt: string;
};
