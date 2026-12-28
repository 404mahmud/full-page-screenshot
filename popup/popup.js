const button = document.getElementById('capture');
const progressBox = document.getElementById('progress');
const barFill = document.getElementById('bar-fill');
const progressText = document.getElementById('progress-text');
const errorText = document.getElementById('error');

function showBusy(busy) {
  button.disabled = busy;
  button.textContent = busy ? 'Capturing…' : 'Capture entire page';
  progressBox.hidden = !busy;
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'progress') return;
  if (msg.phase === 'preparing') {
    progressText.textContent = 'Loading page content…';
    barFill.style.width = '0%';
  } else if (msg.phase === 'capturing') {
    progressText.textContent = `Capturing ${msg.done} of ${msg.total}`;
    barFill.style.width = `${Math.round((msg.done / msg.total) * 100)}%`;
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
    errorText.textContent = res?.error || 'Capture failed.';
    errorText.hidden = false;
  }
});

// Show the real shortcut if the user changed it, and reflect a capture already running.
chrome.commands.getAll().then((cmds) => {
  const c = cmds.find((x) => x.name === 'capture-full-page');
  document.getElementById('shortcut').textContent = c?.shortcut || 'not set';
});
chrome.runtime.sendMessage({ type: 'get-status' }).then((s) => s?.busy && showBusy(true)).catch(() => {});
