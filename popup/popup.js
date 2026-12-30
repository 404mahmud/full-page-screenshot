import { listCaptures, deleteCapture } from '../lib/db.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { RELEASE_PAGE, availableUpdate, dismissUpdate } from '../lib/update.js';

const button = document.getElementById('capture');
const modeButtons = document.querySelectorAll('#modes button, #tabs button');
const delaySelect = document.getElementById('delay');
const cancelButton = document.getElementById('cancel');
const progressBox = document.getElementById('progress');
const barFill = document.getElementById('bar-fill');
const progressText = document.getElementById('progress-text');
const errorText = document.getElementById('error');
const recentBox = document.getElementById('recent');
const recentList = document.getElementById('recent-list');

function showBusy(busy) {
  modeButtons.forEach((b) => (b.disabled = busy));
  delaySelect.disabled = busy;
  button.textContent = busy ? 'Capturing…' : 'Capture entire page';
  progressBox.hidden = !busy;
  cancelButton.disabled = false;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'progress') return;
  if (msg.phase === 'waiting') {
    progressText.textContent = `Starting in ${msg.done}…`;
  } else if (msg.phase === 'saving') {
    progressText.textContent = 'Saving…';
    barFill.style.width = '100%';
  } else if (msg.phase === 'preparing') {
    progressText.textContent = 'Loading page content…';
    barFill.style.width = '0%';
  } else if (msg.phase === 'capturing') {
    progressText.textContent = `Capturing ${msg.done} of ${msg.total}`;
    barFill.style.width = `${Math.round((msg.done / msg.total) * 100)}%`;
  } else if (msg.phase === 'done') {
    showBusy(false);
  }
});

function showError(message) {
  errorText.textContent = message;
  errorText.hidden = false;
}

async function start(mode) {
  const delay = Number(delaySelect.value);
  errorText.hidden = true;
  showBusy(true);
  const res = await chrome.runtime
    .sendMessage({ type: 'start-capture', mode, delay })
    .catch((e) => ({ ok: false, error: e.message }));
  if (res?.ok) {
    window.close(); // the preview is opening, or the page is needed for a menu or the selection
  } else {
    showBusy(false);
    if (!res?.cancelled) showError(res?.error || 'Capture failed.');
  }
}

document.querySelectorAll('#modes button').forEach((b) => b.addEventListener('click', () => start(b.dataset.mode)));
delaySelect.addEventListener('change', () => setSettings({ delay: Number(delaySelect.value) }));
document.getElementById('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

cancelButton.addEventListener('click', () => {
  cancelButton.disabled = true;
  progressText.textContent = 'Stopping…';
  chrome.runtime.sendMessage({ type: 'cancel-capture' }).catch(() => {});
});

// ---------- several tabs ----------

const ALL_SITES = { origins: ['<all_urls>'] };
let tabIds = [];

async function showTabs() {
  const tabs = await chrome.tabs.query({ highlighted: true, currentWindow: true });
  tabIds = tabs.map((t) => t.id);
  document.getElementById('tabs').hidden = tabs.length < 2;
  document.getElementById('tab-count').textContent = tabs.length;
}

async function startTabs(together) {
  errorText.hidden = true;
  try {
    // Chrome may close the popup to ask for access, so background.js carries on from
    // `pendingTabs` once it is given.
    const saved = chrome.storage.session.set({ pendingTabs: { tabIds, together, at: Date.now() } });
    const had = chrome.permissions.contains(ALL_SITES);
    if (!(await chrome.permissions.request(ALL_SITES))) {
      await saved;
      await chrome.storage.session.remove('pendingTabs');
      showError('To capture several tabs, Chrome needs your permission to read them.');
      return;
    }
    if (await had) {
      await chrome.storage.session.remove('pendingTabs');
      await chrome.runtime.sendMessage({ type: 'capture-tabs', tabIds, together });
    }
    window.close();
  } catch (err) {
    showError(err.message);
  }
}

document.getElementById('tabs-together').addEventListener('click', () => startTabs(true));
document.getElementById('tabs-separate').addEventListener('click', () => startTabs(false));

// ---------- new version ----------

async function showUpdate() {
  const version = await availableUpdate();
  document.getElementById('update').hidden = !version;
  document.getElementById('update-version').textContent = version || '';
}

document.getElementById('update-open').addEventListener('click', async () => {
  await chrome.tabs.create({ url: RELEASE_PAGE });
  window.close();
});
document.getElementById('update-dismiss').addEventListener('click', async () => {
  await dismissUpdate(document.getElementById('update-version').textContent);
  await showUpdate();
});
chrome.storage.onChanged.addListener((changes) => changes.latestVersion && showUpdate());

// ---------- recent captures ----------

function span(text, className) {
  const el = document.createElement('span');
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function renderRecent() {
  const captures = await listCaptures();
  recentBox.hidden = captures.length === 0;
  recentList.replaceChildren(
    ...captures.map((c) => {
      const when = new Date(c.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open';
      open.title = c.title;
      open.append(span(c.title), span([hostOf(c.url), when].filter(Boolean).join(' · '), 'when'));
      open.addEventListener('click', async () => {
        await chrome.tabs.create({ url: chrome.runtime.getURL(`result/result.html?id=${encodeURIComponent(c.id)}`) });
        window.close();
      });

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'delete';
      del.textContent = '✕';
      del.title = 'Delete this capture';
      del.setAttribute('aria-label', `Delete ${c.title}`);
      del.addEventListener('click', async () => {
        await deleteCapture(c.id);
        await renderRecent();
      });

      const li = document.createElement('li');
      li.append(open, del);
      return li;
    })
  );
}

document.getElementById('clear-recent').addEventListener('click', async () => {
  for (const c of await listCaptures()) await deleteCapture(c.id);
  await renderRecent();
});

// ---------- init ----------

// Show the real shortcut if the user changed it, and reflect a capture already running.
chrome.commands.getAll().then((cmds) => {
  const c = cmds.find((x) => x.name === 'capture-full-page');
  document.getElementById('shortcut').textContent = c?.shortcut || 'not set';
});
chrome.runtime.sendMessage({ type: 'get-status' }).then((s) => s?.busy && showBusy(true)).catch(() => {});
renderRecent().catch(console.error);
showTabs().catch(console.error);
showUpdate().catch(console.error);
chrome.runtime.sendMessage({ type: 'popup-opened' }).catch(() => {}); // looks for a new version once a day
getSettings().then(({ delay, afterCapture }) => {
  delaySelect.value = delay;
  document.getElementById('after').textContent =
    afterCapture === 'preview' ? 'Opens a preview.' : `Saves a ${afterCapture.toUpperCase()} straight away.`;
});
// An error from a capture that ran while the popup was closed.
chrome.storage.session.get('lastError').then(({ lastError }) => {
  if (!lastError) return;
  showError(lastError);
  chrome.storage.session.remove('lastError');
});
