import { saveCapture, pruneCaptures } from './lib/db.js';
import { getSettings } from './lib/settings.js';
import { availableUpdate, checkForUpdate } from './lib/update.js';

// Chrome allows about 2 captureVisibleTab calls per second.
const MIN_CAPTURE_INTERVAL_MS = 550;
// Safety limit for infinite-scroll pages.
const MAX_CAPTURES = 120;
// Slices overlap a little so rounding on zoomed or high-DPI screens leaves no gaps.
const OVERLAP_PX = 2;
const KEEP_CAPTURES = 5;
const MAX_TABS = 20;
const TAB_LOAD_MS = 20_000;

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
    const popupStays = ['full', 'visible'].includes(mode) && !delay;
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
  if (msg?.type === 'element-picked' && sender.tab) {
    runCapture(sender.tab, { mode: 'element', picked: true }).catch(reportError);
  }
  if (msg?.type === 'hiding-done' && sender.tab) {
    runCapture(sender.tab, { mode: msg.mode === 'visible' ? 'visible' : 'full', hidden: true }).catch(reportError);
  }
  if (msg?.type === 'capture-tabs') {
    captureTabs(msg.tabIds, msg.together).catch(reportError);
    sendResponse({ ok: true });
  }
  if (msg?.type === 'popup-opened') {
    refreshUpdate();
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

// ---------- right-click menu ----------

const MENU = [
  ['full', 'Capture entire page'],
  ['visible', 'Capture visible part'],
  ['area', 'Select an area'],
  ['element', 'Pick an element'],
  ['hide', 'Hide parts, then capture'],
];

async function buildMenu() {
  const { contextMenu } = await getSettings();
  await chrome.contextMenus.removeAll();
  if (!contextMenu) return;
  for (const [id, title] of MENU) {
    chrome.contextMenus.create(
      {
        id,
        title,
        contexts: ['page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio'],
        documentUrlPatterns: ['http://*/*', 'https://*/*', 'file:///*'],
      },
      () => chrome.runtime.lastError // two rebuilds at once try to add the same item
    );
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  runCapture(tab, { mode: info.menuItemId }).catch(reportError);
});

// ---------- start-up, settings and updates ----------

function refreshUpdate() {
  return checkForUpdate()
    .catch((err) => console.warn('Could not check for a new version:', err.message))
    .then(() => !busy && setBadge(''));
}

chrome.runtime.onInstalled.addListener(() => {
  buildMenu();
  refreshUpdate();
});
chrome.runtime.onStartup.addListener(refreshUpdate);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.contextMenu) buildMenu();
  if (changes.updateCheck || changes.dismissedVersion) refreshUpdate();
});

// Several tabs need access to all sites, which the popup asks for. The question can close
// the popup, so the capture starts here once access is given.
chrome.permissions.onAdded.addListener(async () => {
  const { pendingTabs } = await chrome.storage.session.get('pendingTabs');
  await chrome.storage.session.remove('pendingTabs');
  if (!pendingTabs || Date.now() - pendingTabs.at > 120_000) return;
  captureTabs(pendingTabs.tabIds, pendingTabs.together).catch(reportError);
});

// ---------- errors and progress ----------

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

// An empty text shows whether there is a new version instead.
async function setBadge(text, color = '#1565c0') {
  if (!text && (await availableUpdate().catch(() => null))) {
    if (busy) return;
    [text, color] = ['NEW', '#2e7d32'];
  }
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

// One capture job at a time. `job` may return [text, colour] to show on the icon at the end.
async function exclusive(job) {
  if (busy) throw new Error('A capture is already running.');
  busy = true;
  cancelled = false;
  let finalBadge = null;
  try {
    await chrome.storage.session.remove('lastError');
    finalBadge = await job();
  } finally {
    busy = false;
    if (finalBadge) flashBadge(...finalBadge);
    else setBadge('');
    chrome.runtime.sendMessage({ type: 'progress', phase: 'done' }).catch(() => {});
  }
}

// mode: 'full', 'visible', 'area', 'element' or 'hide'. The last three first let the user
// choose something on the page. That sends a message, which starts a second run with the
// result: `rect`, `picked`, or `hidden` with the mode to use.
async function runCapture(tab, { mode = 'full', delay = 0, rect = null, picked = false, hidden = false }) {
  try {
    await exclusive(async () => {
      checkAllowed(tab);
      if (delay) {
        await countDown(delay);
        tab = await chrome.tabs.get(tab.id); // it may have changed in the meantime
        checkAllowed(tab);
      }
      if (mode === 'area' && !rect) {
        await inject(tab, 'content/select.js');
        return null;
      }
      if (mode === 'hide' || (mode === 'element' && !picked)) {
        await inject(tab, 'content/pick.js');
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: (hiding) => window.__fpsPick(hiding),
          args: [mode === 'hide'],
        });
        return null;
      }

      progress(0, 0, 'preparing');
      const settings = await getSettings();
      const id = await captureAndStore(tab, settings, mode, rect);
      pruneCaptures(KEEP_CAPTURES).catch(() => {});

      if (settings.afterCapture === 'preview') {
        await openPreview(id, tab);
        return null;
      }
      progress(0, 0, 'saving');
      try {
        await saveInBackground([id], settings);
        return ['✓', '#2e7d32'];
      } catch (err) {
        // The capture itself is fine, so show it instead of losing it.
        console.warn('Could not save directly:', err);
        await openPreview(id, tab);
        return null;
      }
    });
  } finally {
    if (hidden) {
      await chrome.scripting
        .executeScript({ target: { tabId: tab.id }, func: () => window.__fpsRestoreHidden?.() })
        .catch(() => {});
    }
  }
}

async function captureAndStore(tab, settings, mode, rect) {
  const capture = ['full', 'element'].includes(mode)
    ? await captureScrolling(tab, settings, mode === 'element')
    : await captureScreen(tab, settings, rect);
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  await saveCapture({ id, createdAt: Date.now(), title: tab.title || 'page', url: tab.url || '', mode, ...capture });
  return id;
}

// ---------- several tabs ----------

async function showTab(tabId) {
  await chrome.tabs.update(tabId, { active: true });
  const end = Date.now() + TAB_LOAD_MS;
  let tab = await chrome.tabs.get(tabId);
  // Chrome unloads tabs that haven't been used for a while; showing one loads it again.
  while (tab.status !== 'complete' && Date.now() < end) {
    await sleep(200);
    throwIfCancelled();
    tab = await chrome.tabs.get(tabId);
  }
  await sleep(300);
  return tab;
}

// `together`: one PDF with every tab. Otherwise each is handled like a normal capture.
function captureTabs(tabIds, together) {
  return exclusive(async () => {
    if (tabIds.length > MAX_TABS) throw new Error(`Select ${MAX_TABS} tabs or fewer.`);
    const settings = await getSettings();
    const { windowId } = await chrome.tabs.get(tabIds[0]);
    const selected = await chrome.tabs.query({ windowId, highlighted: true });
    const done = []; // { id, tab }
    let failed = 0;
    let problem = '';
    try {
      for (const tabId of tabIds) {
        throwIfCancelled();
        progress(0, 0, 'preparing');
        let tab = null;
        try {
          tab = await showTab(tabId);
          checkAllowed(tab);
          done.push({ id: await captureAndStore(tab, settings, 'full'), tab });
        } catch (err) {
          if (err instanceof CancelledError) throw err;
          console.warn(err);
          failed++;
          problem ||= `${tab?.title ? `"${tab.title.slice(0, 60)}": ` : ''}${err.message}`;
        }
      }
    } finally {
      // Select the same tabs again, with the one the user was on in front.
      const tabs = selected.sort((a, b) => b.active - a.active).map((t) => t.index);
      await chrome.tabs.highlight({ windowId, tabs }).catch(() => {});
      await pruneCaptures(Math.max(KEEP_CAPTURES, done.length)).catch(() => {});
    }
    if (!done.length) throw new Error(`None of the tabs could be captured. ${problem}`);

    if (together) {
      progress(0, 0, 'saving');
      await saveInBackground(done.map((d) => d.id), { ...settings, afterCapture: 'pdf' });
    } else {
      for (const { id, tab } of done) {
        if (settings.afterCapture === 'preview') await openPreview(id, tab, false);
        else {
          progress(0, 0, 'saving');
          await saveInBackground([id], settings);
        }
      }
    }
    if (!failed) return ['✓', '#2e7d32'];
    await chrome.storage.session.set({
      lastError: `${failed} of ${tabIds.length} tabs could not be captured. ${problem}`,
    });
    return ['!', '#c62828'];
  });
}

async function openPreview(id, { id: openerTabId }, active = true) {
  const { index } = await chrome.tabs.get(openerTabId);
  return chrome.tabs.create({
    url: chrome.runtime.getURL(`result/result.html?id=${encodeURIComponent(id)}`),
    index: index + 1,
    openerTabId,
    active,
  });
}

async function takeShot(tabId) {
  const current = await chrome.tabs.get(tabId);
  if (!current.active) throw new Error('Capture stopped: the tab was switched during capture.');
  const dataUrl = await chrome.tabs.captureVisibleTab(current.windowId, { format: 'png' });
  return (await fetch(dataUrl)).blob();
}

// Text and links are a bonus: never let them break a capture.
async function collectContent(tabId, crop, offsetY, settings) {
  const want = { text: settings.selectableText, links: settings.pdfLinks };
  const found = await callHelper(tabId, 'collectContent', crop, offsetY, want).catch(() => null);
  return found || { words: [], links: [], blocks: [] };
}

async function captureScreen(tab, settings, rect) {
  await inject(tab, 'content/capture.js');
  const info = await callHelper(tab.id, 'measureScreen');
  if (!info) throw new Error('Could not measure the page.');
  const crop = rect || info.crop;
  const blob = await takeShot(tab.id);
  const content = await collectContent(tab.id, crop, 0, settings);
  return { ...info, crop, totalHeight: crop.h, truncated: false, pieces: [{ y: 0, blob }], ...content };
}

// The whole page, or the whole of the element picked on it.
async function captureScrolling(tab, settings, picked) {
  const tabId = tab.id;
  await inject(tab, 'content/capture.js');
  capturingTabId = tabId;
  try {
    const info = await callHelper(tabId, 'prepare', picked);
    throwIfCancelled();
    if (!info) throw new Error(picked ? 'That element is no longer on the page.' : 'Could not measure the page.');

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
    const contents = [];
    let lastCapture = 0;
    for (let i = 0; i < positions.length; i++) {
      const actualY = await callHelper(tabId, 'scrollTo', positions[i], i === 0);
      throwIfCancelled();
      contents.push(await collectContent(tabId, info.crop, actualY, settings));

      const wait = lastCapture + MIN_CAPTURE_INTERVAL_MS - Date.now();
      if (wait > 0) await sleep(wait);
      throwIfCancelled();
      lastCapture = Date.now();
      pieces.push({ y: actualY, blob: await takeShot(tabId) });

      progress(i + 1, positions.length, 'capturing');
    }

    // Where pieces overlap, the later one is on top in the image, so its content counts.
    const nextStart = (i) => pieces[i + 1]?.y ?? Infinity;
    const words = contents.flatMap((c, i) => c.words.filter(([, , y, , h]) => y + h / 2 < nextStart(i)));
    const links = contents.flatMap((c, i) =>
      c.links
        .map(([url, x, y, w, h]) => [url, x, y, w, Math.min(h, nextStart(i) - y)])
        .filter(([, , , , h]) => h >= 2)
    );
    // Tall elements are seen in several pieces; keep each once.
    const blocks = [...new Map(contents.flatMap((c) => c.blocks).map((block) => [block[0], block])).values()];

    return {
      innerWidth: info.innerWidth,
      pixelRatio: info.pixelRatio,
      crop: info.crop,
      // If the last scroll was clamped, the page is shorter than measured: trust the real offsets.
      totalHeight: Math.min(info.totalHeight, pieces.at(-1).y + info.crop.h),
      truncated,
      pieces,
      words,
      links,
      blocks,
    };
  } finally {
    capturingTabId = null;
    await callHelper(tabId, 'restore').catch(() => {});
  }
}

// ---------- saving without the preview ----------

// Service workers can't make files to download, so a hidden page does it.
let unfinishedSaves = 0;

async function saveInBackground(ids, settings) {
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
    const res = await chrome.runtime.sendMessage({ type: 'offscreen-export', ids, settings });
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
