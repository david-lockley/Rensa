import { browser } from 'wxt/browser';

function archiveUrl(bytes: Uint8Array, mime: string): { url: string; release: () => void } {
  // Firefox rejects data: downloads; its background page supports Blob URLs.
  if (typeof URL.createObjectURL === 'function') {
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type: mime }));
    return { url, release: () => URL.revokeObjectURL(url) };
  }
  // Chrome service workers have no createObjectURL; downloads supports data URLs.
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { url: `data:${mime};base64,${btoa(text)}`, release: () => {} };
}
export async function downloadBytes(bytes: Uint8Array, mime: string, filename: string): Promise<number> {
  const resource = archiveUrl(bytes, mime);
  try { return await download(resource.url, filename); }
  catch { throw new Error(`Could not save ${filename}; check browser downloads and permissions`); }
  finally { resource.release(); }
}

async function download(url: string, filename: string): Promise<number> {
  const id = await browser.downloads.download({ url, filename, saveAs: false, conflictAction: 'overwrite' });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Download is still pending; check your browser downloads')), 60_000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      browser.downloads.onChanged.removeListener(changed);
      error ? reject(error) : resolve();
    };
    const changed = (delta: { id: number; state?: { current?: string }; error?: { current?: string } }) => {
      if (delta.id !== id) return;
      if (delta.state?.current === 'complete') finish();
      else if (delta.state?.current === 'interrupted' || delta.error?.current) finish(new Error(delta.error?.current || 'Download interrupted'));
    };
    browser.downloads.onChanged.addListener(changed);
    void browser.downloads.search({ id }).then(items => {
      if (items[0]?.state === 'complete') finish();
      else if (items[0]?.state === 'interrupted') finish(new Error('Download interrupted'));
    }).catch(error => finish(error instanceof Error ? error : new Error('Cannot inspect download')));
  });
  return id;
}

