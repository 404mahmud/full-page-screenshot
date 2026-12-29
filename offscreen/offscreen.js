// Hidden page for "save straight away": joins a stored capture and downloads it.
// Only chrome.runtime works here, so background.js passes the settings and starts the download.
import { getCapture } from '../lib/db.js';
import { exportFile, newDocument, stitch } from '../lib/render.js';

async function run({ id, settings }) {
  const capture = await getCapture(id);
  if (!capture) throw new Error('The capture is no longer stored.');
  // Messages also keep the service worker awake during long exports.
  const ping = () => chrome.runtime.sendMessage({ type: 'progress', phase: 'saving' }).catch(() => {});
  const doc = newDocument(capture, await stitch(capture, ping), settings.pageDetails);
  const downloads = [];
  await exportFile(doc, settings.afterCapture, settings, {
    onStatus: ping,
    save: async (blob, filename) => {
      const res = await chrome.runtime.sendMessage({ type: 'download', url: URL.createObjectURL(blob), filename });
      if (res?.error) throw new Error(res.error);
      downloads.push(res.id);
    },
  });
  return downloads;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type !== 'offscreen-export') return;
  run(msg).then(
    (downloads) => sendResponse({ ok: true, downloads }),
    (err) => sendResponse({ ok: false, error: err.message })
  );
  return true;
});
