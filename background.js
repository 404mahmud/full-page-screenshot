import { saveCapture, pruneCaptures } from './lib/db.js';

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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'start-capture') {
    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      captureTab(tab).then(
        () => sendResponse({ ok: true }),
        (err) => sendResponse({ ok: false, error: err.message, cancelled: err instanceof CancelledError })
      );
    });
    return true; // keep the channel open for the async response
  }
  if (msg?.type === 'cancel-capture') {
    cancelCapture();
    sendResponse({ ok: true });
  }
  if (msg?.type === 'get-status') {
    sendResponse({ busy });
  }
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'capture-full-page') return;
  if (busy) {
    cancelCapture(); // pressing the shortcut again stops the capture
    return;
  }
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    await captureTab(tab);
  } catch (err) {
    if (err instanceof CancelledError) return;
    console.error(err);
    await setBadge('ERR', '#c62828');
    setTimeout(() => setBadge(''), 4000);
  }
});

function progress(done, total, phase) {
  chrome.runtime.sendMessage({ type: 'progress', done, total, phase }).catch(() => {});
  const pct = total ? Math.round((done / total) * 100) : 0;
  setBadge(phase === 'capturing' ? `${pct}%` : '…');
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

async function captureTab(tab) {
  if (busy) throw new Error('A capture is already running.');
  if (!tab?.id) throw new Error('No active tab found.');
  if (tab.url && RESTRICTED.some((re) => re.test(tab.url))) {
    throw new Error('Chrome does not allow extensions to capture this page.');
  }

  busy = true;
  cancelled = false;
  const tabId = tab.id;
  let injected = false;
  try {
    progress(0, 0, 'preparing');
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content/capture.js'] });
      injected = true;
      capturingTabId = tabId;
    } catch (e) {
      throw new Error(
        tab.url?.startsWith('file:')
          ? 'To capture local files, enable "Allow access to file URLs" for this extension in chrome://extensions.'
          : `Cannot access this page: ${e.message}`
      );
    }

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
    let lastCapture = 0;
    for (let i = 0; i < positions.length; i++) {
      const actualY = await callHelper(tabId, 'scrollTo', positions[i], i === 0);
      throwIfCancelled();

      const current = await chrome.tabs.get(tabId);
      if (!current.active) throw new Error('Capture stopped: the tab was switched during capture.');

      const wait = lastCapture + MIN_CAPTURE_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      throwIfCancelled();
      lastCapture = Date.now();

      const dataUrl = await chrome.tabs.captureVisibleTab(current.windowId, { format: 'png' });
      const blob = await (await fetch(dataUrl)).blob();
      pieces.push({ y: actualY, blob });

      progress(i + 1, positions.length, 'capturing');
    }

    // If the last scroll was clamped, the page is shorter than measured: trust the real offsets.
    const totalHeight = Math.min(info.totalHeight, pieces.at(-1).y + info.crop.h);

    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await saveCapture({
      id,
      createdAt: Date.now(),
      title: tab.title || 'page',
      url: tab.url || '',
      innerWidth: info.innerWidth,
      pixelRatio: info.pixelRatio,
      crop: info.crop,
      totalHeight,
      truncated,
      pieces,
    });
    pruneCaptures().catch(() => {});

    await chrome.tabs.create({
      url: chrome.runtime.getURL(`result/result.html?id=${encodeURIComponent(id)}`),
      index: tab.index + 1,
      openerTabId: tabId,
    });
  } finally {
    if (injected) await callHelper(tabId, 'restore').catch(() => {});
    busy = false;
    capturingTabId = null;
    setBadge('');
    chrome.runtime.sendMessage({ type: 'progress', phase: 'done' }).catch(() => {});
  }
}
