import { getCapture } from '../lib/db.js';
import { buildPdf } from '../lib/pdf.js';

// Chrome canvases fail above ~32k px per side or ~268M px in area; stay under both.
const MAX_CANVAS_SIDE = 32000;
const MAX_CANVAS_AREA = 200_000_000;
// PDF viewers reject pages taller than 200 inches (14400 pt).
const MAX_PDF_PAGE_PT = 14400;
// PDF pages may end early, within this last part of the page, to avoid cutting text.
const BREAK_SEARCH = 0.2;
const BREAK_MIN_GAP_CSS_PX = 4;
const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };

const $ = (id) => document.getElementById(id);
const statusEl = $('status');
const buttons = [$('copy'), $('dl-png'), $('dl-jpg'), $('dl-pdf')];

let capture = null;
let image = null; // { width, height, scale, segments: [{ canvas, start, height }] }

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

function setBusy(busy) {
  buttons.forEach((b) => (b.disabled = busy));
}

const canvasToBlob = (canvas, type, quality) =>
  new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image encoding failed (image too large?).'))), type, quality)
  );

// ---------- stitching ----------

async function stitch(record) {
  const first = await createImageBitmap(record.pieces[0].blob);
  // Image pixels per CSS pixel. innerWidth is rounded, so it is only a fallback
  // for captures made by version 1.0.0.
  const scale = record.pixelRatio || first.width / record.innerWidth;
  const { width: shotW, height: shotH } = first;
  first.close();

  const { crop } = record;
  const sx = Math.round(crop.x * scale);
  const sy = Math.round(crop.y * scale);
  const width = Math.min(Math.round(crop.w * scale), shotW - sx);
  const sliceH = Math.min(Math.round(crop.h * scale), shotH - sy);
  const height = Math.min(Math.round(record.totalHeight * scale), Math.round(record.pieces.at(-1).y * scale) + sliceH);

  const maxSegH = Math.max(1, Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_AREA / width)));
  const segments = [];
  for (let start = 0; start < height; start += maxSegH) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.min(maxSegH, height - start);
    segments.push({ canvas, start, height: canvas.height, ctx: canvas.getContext('2d') });
  }

  for (let i = 0; i < record.pieces.length; i++) {
    setStatus(`Stitching ${i + 1} of ${record.pieces.length}…`);
    const piece = record.pieces[i];
    const bmp = await createImageBitmap(piece.blob);
    const w = Math.min(width, bmp.width - sx);
    const h = Math.min(sliceH, bmp.height - sy);
    const destY = Math.round(piece.y * scale);
    for (const seg of segments) {
      const top = Math.max(destY, seg.start);
      const bottom = Math.min(destY + h, seg.start + seg.height);
      if (bottom <= top) continue;
      seg.ctx.drawImage(bmp, sx, sy + (top - destY), w, bottom - top, 0, top - seg.start, w, bottom - top);
    }
    bmp.close();
  }

  return { width, height, scale, segments };
}

// Copy rows [y, y + h) of the stitched image into a new canvas.
function sliceCanvas(y, h) {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  for (const seg of image.segments) {
    const top = Math.max(y, seg.start);
    const bottom = Math.min(y + h, seg.start + seg.height);
    if (bottom <= top) continue;
    ctx.drawImage(seg.canvas, 0, top - seg.start, image.width, bottom - top, 0, top - y, image.width, bottom - top);
  }
  return canvas;
}

// ---------- export ----------

function baseFilename() {
  const title = (capture.title || 'screenshot')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80) || 'screenshot';
  const d = new Date(capture.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
  return `${title} ${stamp}`;
}

async function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename });
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

async function exportImages(type, ext, quality) {
  const base = baseFilename();
  const many = image.segments.length > 1;
  for (let i = 0; i < image.segments.length; i++) {
    setStatus(`Encoding ${ext.toUpperCase()}${many ? ` part ${i + 1} of ${image.segments.length}` : ''}…`);
    const blob = await canvasToBlob(image.segments[i].canvas, type, quality);
    await download(blob, many ? `${base} part${i + 1}.${ext}` : `${base}.${ext}`);
  }
  setStatus(many ? `Saved ${image.segments.length} ${ext.toUpperCase()} files (page too tall for one image).` : `Saved ${ext.toUpperCase()}.`);
}

async function copyImage() {
  if (image.segments.length > 1) throw new Error('This page is too tall to copy as one image. Download it instead.');
  setStatus('Copying…');
  const png = canvasToBlob(image.segments[0].canvas, 'image/png');
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  setStatus('Copied. Paste it anywhere with Ctrl+V.');
}

// Find a good row to end a PDF page that starts at y: the lowest blank band (rows
// identical to the one above, such as the gap between two lines of text) in the last
// part of the page. Falls back to the full page height, for example inside a photo.
function findPageBreak(y, maxRows) {
  if (y + maxRows >= image.height) return image.height;
  const searchRows = Math.floor(maxRows * BREAK_SEARCH);
  const top = y + maxRows - searchRows;
  const strip = sliceCanvas(top, searchRows);
  const w = Math.min(500, image.width);
  const small = document.createElement('canvas');
  small.width = w;
  small.height = searchRows;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(strip, 0, 0, w, searchRows);
  const px = ctx.getImageData(0, 0, w, searchRows).data;
  const rowBytes = w * 4;
  const minBand = Math.max(3, Math.round(BREAK_MIN_GAP_CSS_PX * image.scale));

  let band = 0;
  for (let row = searchRows - 1; row > 0; row--) {
    let same = true;
    for (let i = row * rowBytes, end = i + rowBytes; i < end; i++) {
      if (Math.abs(px[i] - px[i - rowBytes]) > 8) {
        same = false;
        break;
      }
    }
    band = same ? band + 1 : 0;
    if (band >= minBand) return top + row + Math.floor(band / 2);
  }
  return y + maxRows;
}

async function exportPdf(layout, quality) {
  let pageW, pageH, ptPerPx, rowsPerPage;
  if (layout === 'single') {
    ptPerPx = 0.75 / image.scale; // 1 CSS px = 0.75 pt
    pageW = image.width * ptPerPx;
    rowsPerPage = Math.floor(MAX_PDF_PAGE_PT / ptPerPx);
  } else {
    [pageW, pageH] = PAPER[layout];
    ptPerPx = pageW / image.width;
    rowsPerPage = Math.floor(pageH / ptPerPx);
  }
  rowsPerPage = Math.max(1, Math.min(rowsPerPage, MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_AREA / image.width)));

  const pages = [];
  for (let y = 0, h; y < image.height; y += h) {
    setStatus(`Building PDF page ${pages.length + 1}…`);
    h = findPageBreak(y, rowsPerPage) - y;
    const canvas = sliceCanvas(y, h);
    const jpeg = new Uint8Array(await (await canvasToBlob(canvas, 'image/jpeg', quality)).arrayBuffer());
    const drawH = h * ptPerPx;
    pages.push({
      jpeg,
      imgW: image.width,
      imgH: h,
      pageW,
      pageH: layout === 'single' ? drawH : pageH,
      drawW: pageW,
      drawH,
    });
  }
  await download(buildPdf(pages), `${baseFilename()}.pdf`);
  setStatus(`Saved PDF (${pages.length} page${pages.length === 1 ? '' : 's'}).`);
}

async function runExport(fn) {
  setBusy(true);
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setStatus(err.message || String(err), true);
  } finally {
    setBusy(false);
  }
}

// ---------- settings ----------

const qualityInput = $('jpg-quality');
const layoutSelect = $('pdf-layout');
const quality = () => Number(qualityInput.value) / 100;

qualityInput.addEventListener('input', () => {
  $('jpg-quality-value').textContent = qualityInput.value;
  chrome.storage.local.set({ jpgQuality: Number(qualityInput.value) });
});
layoutSelect.addEventListener('change', () => chrome.storage.local.set({ pdfLayout: layoutSelect.value }));

$('copy').addEventListener('click', () => runExport(copyImage));
$('dl-png').addEventListener('click', () => runExport(() => exportImages('image/png', 'png')));
$('dl-jpg').addEventListener('click', () => runExport(() => exportImages('image/jpeg', 'jpg', quality())));
$('dl-pdf').addEventListener('click', () => runExport(() => exportPdf(layoutSelect.value, quality())));

// ---------- init ----------

async function init() {
  setBusy(true);
  const saved = await chrome.storage.local.get(['jpgQuality', 'pdfLayout']);
  if (saved.jpgQuality) {
    qualityInput.value = saved.jpgQuality;
    $('jpg-quality-value').textContent = saved.jpgQuality;
  }
  if (['a4', 'letter', 'single'].includes(saved.pdfLayout)) layoutSelect.value = saved.pdfLayout;

  const id = new URLSearchParams(location.search).get('id');
  capture = id ? await getCapture(id) : null;
  if (!capture) {
    $('title').textContent = 'Capture not found';
    setStatus('This capture is no longer stored. Take a new screenshot from the extension button.', true);
    return;
  }

  document.title = `Screenshot – ${capture.title}`;
  $('title').textContent = capture.title;
  $('title').title = capture.url;

  image = await stitch(capture);
  for (const seg of image.segments) {
    seg.canvas.style.width = `${Math.round(seg.canvas.width / image.scale)}px`;
    $('preview').appendChild(seg.canvas);
  }

  $('meta').textContent = `${image.width} × ${image.height} px · ${capture.pieces.length} captures · ${capture.url}`;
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
