import { listCaptures, deleteCapture } from '../lib/db.js';

const button = document.getElementById('capture');
const cancelButton = document.getElementById('cancel');
const progressBox = document.getElementById('progress');
const barFill = document.getElementById('bar-fill');
const progressText = document.getElementById('progress-text');
const errorText = document.getElementById('error');
const recentBox = document.getElementById('recent');
const recentList = document.getElementById('recent-list');

function showBusy(busy) {
  button.disabled = busy;
  button.textContent = busy ? 'Capturing…' : 'Capture entire page';
  progressBox.hidden = !busy;
  cancelButton.disabled = false;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'progress') return;
  if (msg.phase === 'preparing') {
    progressText.textContent = 'Loading page content…';
    barFill.style.width = '0%';
  } else if (msg.phase === 'capturing') {
    progressText.textContent = `Capturing ${msg.done} of ${msg.total}`;
    barFill.style.width = `${Math.round((msg.done / msg.total) * 100)}%`;
  } else if (msg.phase === 'done') {
    showBusy(false);
  }
});

button.addEventListener('click', async () => {
  errorText.hidden = true;
  showBusy(true);
  const res = await chrome.runtime.sendMessage({ type: 'start-capture' }).catch((e) => ({ ok: false, error: e.message }));
  if (res?.ok) {
    window.close(); // the preview tab is opening
  } else {
    showBusy(false);
    if (res?.cancelled) return;
    errorText.textContent = res?.error || 'Capture failed.';
    errorText.hidden = false;
  }
});

cancelButton.addEventListener('click', () => {
  cancelButton.disabled = true;
  progressText.textContent = 'Stopping…';
  chrome.runtime.sendMessage({ type: 'cancel-capture' }).catch(() => {});
});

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
