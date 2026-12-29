import { saveCapture, pruneCaptures } from './lib/db.js';
import { getSettings } from './lib/settings.js';

// Chrome allows about 2 captureVisibleTab calls per second.
const MIN_CAPTURE_INTERVAL_MS = 550;
// Safety limit for infinite-scroll pages.
const MAX_CAPTURES = 120;
// Slices overlap a little so rounding on zoomed or high-DPI screens leaves no gaps.
const OVERLAP_PX = 2;

const RESTRICTED = [
  /^chrome:/i,
  /^chrome-extension:/i,
  /^edge:/i,
  /^about:/i,
  /^view-source:/i,
  /^devtools:/i,
  /^https:\/\/chrome\.google\.com\/webstore/i,
  /^https:\/\/chromewebstore\.google\.com/i,
];

let busy = false;
let cancelled = false;
let capturingTabId = null;

class CancelledError extends Error {}

function cancelCapture() {
  if (!busy) return;
  cancelled = true;
  if (capturingTabId !== null) callHelper(capturingTabId, 'cancel').catch(() => {});
}

function throwIfCancelled() {
  if (cancelled) throw new CancelledError('Capture cancelled.');
}

const activeTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'start-capture') {
    const { mode, delay } = msg;
    // The popup can only stay open, and show errors itself, when nothing has to be done on the page.
    const popupStays = mode !== 'area' && !delay;
    const job = activeTab().then((tab) => runCapture(tab, { mode, delay }));
    if (!popupStays) {
      job.catch(reportError);
      sendResponse({ ok: true });
      return;
    }
    job.then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({ ok: false, error: err.message, cancelled: err instanceof CancelledError })
    );
    return true; // keep the channel open for the async response
  }
  if (msg?.type === 'area-selected' && sender.tab) {
    runCapture(sender.tab, { mode: 'area', rect: msg.rect }).catch(reportError);
  }
  if (msg?.type === 'cancel-capture') {
    cancelCapture();
    sendResponse({ ok: true });
  }
  if (msg?.type === 'get-status') {
    sendResponse({ busy });
  }
  if (msg?.type === 'download') {
    // Offscreen documents can't use chrome.downloads themselves.
    chrome.downloads.download({ url: msg.url, filename: msg.filename }).then(
      (id) => sendResponse({ id }),
      (err) => sendResponse({ error: err.message })
    );
    return true;
  }
});

const COMMANDS = { 'capture-full-page': 'full', 'capture-visible': 'visible', 'capture-area': 'area' };

chrome.commands.onCommand.addListener(async (command, tab) => {
  const mode = COMMANDS[command];
  if (!mode) return;
  if (busy) {
    cancelCapture(); // pressing the shortcut again stops the capture
    return;
  }
  runCapture(tab || (await activeTab()), { mode }).catch(reportError);
});

// For captures that run without the popup: mark the icon, and explain when the popup is opened.
async function reportError(err) {
  if (err instanceof CancelledError) return;
  console.warn(err);
  await chrome.storage.session.set({ lastError: err.message });
  await flashBadge('ERR', '#c62828');
}

async function flashBadge(text, color) {
  await setBadge(text, color);
  setTimeout(() => !busy && setBadge(''), 4000);
}

function progress(done, total, phase) {
  chrome.runtime.sendMessage({ type: 'progress', done, total, phase }).catch(() => {});
  if (phase === 'waiting') setBadge(String(done));
  else if (phase === 'capturing') setBadge(`${Math.round((done / total) * 100)}%`);
  else setBadge('…');
}

function setBadge(text, color = '#1565c0') {
  return Promise.all([
    chrome.action.setBadgeText({ text }),
    chrome.action.setBadgeBackgroundColor({ color }),
  ]).catch(() => {});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callHelper(tabId, method, ...args) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (m, a) => window.__fpsHelper[m](...a),
    args: [method, args],
  });
  return res?.result;
}

function checkAllowed(tab) {
  if (!tab?.id) throw new Error('No active tab found.');
  if (tab.url && RESTRICTED.some((re) => re.test(tab.url))) {
    throw new Error('Chrome does not allow extensions to capture this page.');
  }
}

async function inject(tab, file) {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: [file] });
  } catch (e) {
    throw new Error(
      tab.url?.startsWith('file:')
        ? 'To capture local files, enable "Allow access to file URLs" for this extension in chrome://extensions.'
        : `Cannot access this page: ${e.message}`
    );
  }
}

async function countDown(seconds) {
  const end = Date.now() + seconds * 1000;
  let shown = 0;
  for (let left; (left = Math.ceil((end - Date.now()) / 1000)) > 0; ) {
    if (left !== shown) progress(left, seconds, 'waiting');
    shown = left;
    await sleep(100);
    throwIfCancelled();
  }
}

// mode: 'full', 'visible' or 'area'. An area capture runs twice: first to let the user
// draw the box, then again with its `rect`.
async function runCapture(tab, { mode = 'full', delay = 0, rect = null }) {
  if (busy) throw new Error('A capture is already running.');
  checkAllowed(tab);

  busy = true;
  cancelled = false;
  let finalBadge = null;
  try {
    await chrome.storage.session.remove('lastError');
    if (delay) {
      await countDown(delay);
      tab = await chrome.tabs.get(tab.id); // it may have changed in the meantime
      checkAllowed(tab);
    }
    if (mode === 'area' && !rect) {
      await inject(tab, 'content/select.js');
      return;
    }

    progress(0, 0, 'preparing');
    const settings = await getSettings();
    const capture = mode === 'full' ? await captureFullPage(tab, settings) : await captureScreen(tab, settings, rect);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await saveCapture({ id, createdAt: Date.now(), title: tab.title || 'page', url: tab.url || '', mode, ...capture });
    pruneCaptures().catch(() => {});

    if (settings.afterCapture === 'preview') {
      await openPreview(id, tab);
      return;
    }
    progress(0, 0, 'saving');
    try {
      await saveInBackground(id, settings);
      finalBadge = ['✓', '#2e7d32'];
    } catch (err) {
      // The capture itself is fine, so show it instead of losing it.
      console.warn('Could not save directly:', err);
      await openPreview(id, tab);
    }
  } finally {
    busy = false;
    if (finalBadge) flashBadge(...finalBadge);
    else setBadge('');
    chrome.runtime.sendMessage({ type: 'progress', phase: 'done' }).catch(() => {});
  }
}

function openPreview(id, tab) {
  return chrome.tabs.create({
    url: chrome.runtime.getURL(`result/result.html?id=${encodeURIComponent(id)}`),
    index: tab.index + 1,
    openerTabId: tab.id,
  });
}

async function takeShot(tabId) {
  const current = await chrome.tabs.get(tabId);
  if (!current.active) throw new Error('Capture stopped: the tab was switched during capture.');
  const dataUrl = await chrome.tabs.captureVisibleTab(current.windowId, { format: 'png' });
  return (await fetch(dataUrl)).blob();
}

// Text is a bonus: never let it break a capture.
async function collectText(tabId, crop, offsetY) {
  return (await callHelper(tabId, 'collectText', crop, offsetY).catch(() => null)) || [];
}

async function captureScreen(tab, settings, rect) {
  await inject(tab, 'content/capture.js');
  const info = await callHelper(tab.id, 'measureScreen');
  if (!info) throw new Error('Could not measure the page.');
  const crop = rect || info.crop;
  const blob = await takeShot(tab.id);
  const words = settings.selectableText ? await collectText(tab.id, crop, 0) : [];
  return { ...info, crop, totalHeight: crop.h, truncated: false, pieces: [{ y: 0, blob }], words };
}

async function captureFullPage(tab, settings) {
  const tabId = tab.id;
  await inject(tab, 'content/capture.js');
  capturingTabId = tabId;
  try {
    const info = await callHelper(tabId, 'prepare');
    throwIfCancelled();
    if (!info) throw new Error('Could not measure the page.');

    // Scroll positions to capture at, clamped so the last one ends exactly at the bottom.
    const step = Math.max(1, Math.floor(info.crop.h) - OVERLAP_PX);
    const maxScroll = Math.max(0, info.totalHeight - info.crop.h);
    const positions = [];
    for (let y = 0; y < maxScroll; y += step) positions.push(y);
    positions.push(maxScroll);
    let truncated = false;
    if (positions.length > MAX_CAPTURES) {
      positions.length = MAX_CAPTURES;
      truncated = true;
    }

    const pieces = [];
    const wordsByPiece = [];
    let lastCapture = 0;
    for (let i = 0; i < positions.length; i++) {
      const actualY = await callHelper(tabId, 'scrollTo', positions[i], i === 0);
      throwIfCancelled();
      wordsByPiece.push(settings.selectableText ? await collectText(tabId, info.crop, actualY) : []);

      const wait = lastCapture + MIN_CAPTURE_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      throwIfCancelled();
      lastCapture = Date.now();
      pieces.push({ y: actualY, blob: await takeShot(tabId) });

      progress(i + 1, positions.length, 'capturing');
    }

    // Where pieces overlap, the later one is on top in the image, so its words count.
    const words = wordsByPiece.flatMap((list, i) => {
      const end = pieces[i + 1]?.y ?? Infinity;
      return list.filter(([, , y, , h]) => y + h / 2 < end);
    });

    return {
      innerWidth: info.innerWidth,
      pixelRatio: info.pixelRatio,
      crop: info.crop,
      // If the last scroll was clamped, the page is shorter than measured: trust the real offsets.
      totalHeight: Math.min(info.totalHeight, pieces.at(-1).y + info.crop.h),
      truncated,
      pieces,
      words,
    };
  } finally {
    capturingTabId = null;
    await callHelper(tabId, 'restore').catch(() => {});
  }
}

// ---------- saving without the preview ----------

// Service workers can't make files to download, so a hidden page does it.
let unfinishedSaves = 0;

async function saveInBackground(id, settings) {
  unfinishedSaves++;
  let downloads = [];
  try {
    await chrome.offscreen
      .createDocument({
        url: 'offscreen/offscreen.html',
        reasons: ['BLOBS'],
        justification: 'Join the captured pieces and create the file to download.',
      })
      .catch((err) => {
        // Reuse the page if an earlier download still needs it.
        if (!/single offscreen/i.test(err.message)) throw err;
      });
    const res = await chrome.runtime.sendMessage({ type: 'offscreen-export', id, settings });
    if (!res?.ok) throw new Error(res?.error || 'Saving failed.');
    downloads = res.downloads;
  } finally {
    closeWhenDownloaded(downloads).catch(console.warn);
  }
}

// The hidden page holds the file's contents, so it must stay until Chrome has written them.
async function closeWhenDownloaded(ids) {
  for (let i = 0; i < 600; i++) {
    const items = await Promise.all(ids.map((id) => chrome.downloads.search({ id })));
    if (!items.flat().some((d) => d.state === 'in_progress')) break;
    await sleep(500);
  }
  unfinishedSaves--;
  if (!unfinishedSaves) await chrome.offscreen.closeDocument().catch(() => {});
}
