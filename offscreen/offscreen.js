// Hidden page for "save straight away": joins stored captures and downloads them.
// Only chrome.runtime works here, so background.js passes the settings and starts the download.
import { getCapture } from '../lib/db.js';
import { exportFile, exportTogether, newDocument, stitch } from '../lib/render.js';

// Several ids become one PDF.
async function run({ ids, settings }) {
  // Messages also keep the service worker awake during long exports.
  const ping = () => chrome.runtime.sendMessage({ type: 'progress', phase: 'saving' }).catch(() => {});
  const load = async (i) => {
    const capture = await getCapture(ids[i]);
    if (!capture) throw new Error('The capture is no longer stored.');
    return newDocument(capture, await stitch(capture, ping), settings.pageDetails);
  };
  const downloads = [];
  const output = {
    onStatus: ping,
    save: async (blob, filename) => {
      const res = await chrome.runtime.sendMessage({ type: 'download', url: URL.createObjectURL(blob), filename });
      if (res?.error) throw new Error(res.error);
      downloads.push(res.id);
    },
  };
  if (ids.length > 1) await exportTogether(ids.length, load, settings, output);
  else await exportFile(await load(0), settings.afterCapture, settings, output);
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
