import { getCapture } from '../lib/db.js';
import { copyBlob, exportFile, newDocument, outputSize, stitch } from '../lib/render.js';
import { getSettings, setSettings } from '../lib/settings.js';
import { createEditor } from './editor.js';

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const buttons = [$('copy'), $('dl-png'), $('dl-jpg'), $('dl-pdf')];

let doc = null; // see lib/render.js
let editor = null;

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function setBusy(busy) {
  buttons.forEach((b) => (b.disabled = busy));
}

async function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

async function run(job) {
  editor.finishText(); // text still being typed belongs in the file
  setBusy(true);
  setStatus('Preparing…');
  try {
    await job();
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  } finally {
    setBusy(false);
  }
}

const save = (format) =>
  run(async () => {
    const settings = {
      ...(await getSettings()),
      jpgQuality: Number($('jpg-quality').value),
      pdfLayout: $('pdf-layout').value,
    };
    setStatus(await exportFile(doc, format, settings, { onStatus: setStatus, save: download }));
  });

const copy = () =>
  run(async () => {
    setStatus('Copying…');
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': copyBlob(doc) })]);
    setStatus('Copied. Paste it anywhere with Ctrl+V.');
  });

$('copy').addEventListener('click', copy);
for (const format of ['png', 'jpg', 'pdf']) $(`dl-${format}`).addEventListener('click', () => save(format));

// ---------- options on this page ----------

$('jpg-quality').addEventListener('input', () => {
  $('jpg-quality-value').textContent = $('jpg-quality').value;
  setSettings({ jpgQuality: Number($('jpg-quality').value) });
});
$('pdf-layout').addEventListener('change', () => setSettings({ pdfLayout: $('pdf-layout').value }));
$('page-details').addEventListener('change', () => {
  setSettings({ pageDetails: $('page-details').checked });
  if (!doc) return;
  doc.pageDetails = $('page-details').checked;
  editor.layout();
  showSize();
});
$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

function showSize() {
  const { width, height } = outputSize(doc);
  $('meta').textContent = `${width} × ${height} px · ${doc.capture.url}`;
  $('meta').title = doc.capture.url; // long addresses are cut off
}

// ---------- init ----------

async function init() {
  setBusy(true);
  const settings = await getSettings();
  $('jpg-quality').value = settings.jpgQuality;
  $('jpg-quality-value').textContent = settings.jpgQuality;
  $('pdf-layout').value = settings.pdfLayout;
  $('page-details').checked = settings.pageDetails;

  const id = new URLSearchParams(location.search).get('id');
  const capture = id ? await getCapture(id) : null;
  if (!capture) {
    $('title').textContent = 'Capture not found';
    setStatus('This capture is no longer stored. Take a new screenshot from the extension button.', true);
    return;
  }

  document.title = `Screenshot – ${capture.title}`;
  $('title').textContent = capture.title;
  $('title').title = capture.url;

  doc = newDocument(capture, await stitch(capture, setStatus), $('page-details').checked);
  editor = createEditor(doc, { onChange: showSize });

  if (capture.truncated) {
    $('warning').textContent = 'This page kept growing (infinite scroll), so the capture was stopped at the length limit.';
    $('warning').hidden = false;
  }
  setStatus('Ready. Choose a format to download.');
  setBusy(false);
}

init().catch((err) => {
  console.error(err);
  setStatus(`Could not build the screenshot: ${err.message}`, true);
});
