// Turns a stored capture into the finished image: joins the pieces, then applies the crop,
// the markup and the page details, and exports PNG, JPG or PDF. Used by the preview page
// and by the hidden page that saves files straight away.
//
// A "document" is { capture, base, crop, shapes, pageDetails }. The crop and the shapes are
// in pixels of the joined page (`base`), so they don't change when the crop does.
import { buildPdf } from './pdf.js';
import { buildFilename } from './settings.js';

// Chrome canvases fail above ~32k px per side or ~268M px in area; stay under both.
const MAX_CANVAS_SIDE = 32000;
const MAX_CANVAS_AREA = 200_000_000;
// PDF viewers reject pages taller than 200 inches (14400 pt).
const MAX_PDF_PAGE_PT = 14400;
// PDF pages may end early, within this last part of the page, to avoid cutting text.
const BREAK_SEARCH = 0.2;
const BREAK_MIN_GAP_CSS_PX = 4;
const PT_PER_CSS_PX = 0.75;
const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
const FONT = 'system-ui, -apple-system, "Segoe UI", sans-serif';
// Blurred areas keep one colour per block of this size, too coarse to read text from.
const BLUR_BLOCK_CSS_PX = 16;

function makeCanvas(width, height, options) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return [canvas, canvas.getContext('2d', options)];
}

const canvasToBlob = (canvas, type, quality) =>
  new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Image encoding failed (image too large?).'))), type, quality)
  );

const maxRows = (width) => Math.max(1, Math.min(MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_AREA / width)));

// ---------- joining the pieces ----------

export async function stitch(record, onStatus = () => {}) {
  const first = await createImageBitmap(record.pieces[0].blob);
  // Image pixels per CSS pixel. innerWidth is rounded, so it is only a fallback
  // for captures made by version 1.0.0.
  const scale = record.pixelRatio || first.width / record.innerWidth;
  const { width: shotW, height: shotH } = first;
  first.close();

  const { crop } = record;
  const sx = Math.min(Math.round(crop.x * scale), shotW - 1);
  const sy = Math.min(Math.round(crop.y * scale), shotH - 1);
  const width = Math.max(1, Math.min(Math.round(crop.w * scale), shotW - sx));
  const sliceH = Math.max(1, Math.min(Math.round(crop.h * scale), shotH - sy));
  const height = Math.max(
    1,
    Math.min(Math.round(record.totalHeight * scale), Math.round(record.pieces.at(-1).y * scale) + sliceH)
  );

  const segments = [];
  for (let start = 0; start < height; start += maxRows(width)) {
    const [canvas, ctx] = makeCanvas(width, Math.min(maxRows(width), height - start));
    segments.push({ canvas, start, height: canvas.height, ctx });
  }

  for (let i = 0; i < record.pieces.length; i++) {
    onStatus(`Stitching ${i + 1} of ${record.pieces.length}…`);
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

export function newDocument(capture, base, pageDetails) {
  return { capture, base, crop: { x: 0, y: 0, w: base.width, h: base.height }, shapes: [], pageDetails };
}

// Draw part of the joined page into `ctx` at dx, dy, scaled to dw × dh.
function drawBase(ctx, base, { x, y, w, h }, dx, dy, dw, dh) {
  for (const seg of base.segments) {
    const top = Math.max(y, seg.start);
    const bottom = Math.min(y + h, seg.start + seg.height);
    if (bottom <= top) continue;
    ctx.drawImage(
      seg.canvas, x, top - seg.start, w, bottom - top,
      dx, dy + ((top - y) / h) * dh, dw, ((bottom - top) / h) * dh
    );
  }
}

// ---------- markup ----------
// Shapes: { type: 'arrow' | 'box' | 'blur' | 'cover', x1, y1, x2, y2, color, size }
//         { type: 'text', x1, y1, text, color, size }

// Whole pixels, so hidden areas have no see-through edges.
export function shapeRect({ x1, y1, x2, y2 }) {
  const x = Math.floor(Math.min(x1, x2));
  const y = Math.floor(Math.min(y1, y2));
  return { x, y, w: Math.ceil(Math.max(x1, x2)) - x, h: Math.ceil(Math.max(y1, y2)) - y };
}

const blurCache = new WeakMap(); // shape -> tiny picture

function blurred(shape, base) {
  if (blurCache.has(shape)) return blurCache.get(shape);
  const rect = shapeRect(shape);
  const block = BLUR_BLOCK_CSS_PX * base.scale;
  const w = Math.max(1, Math.round(rect.w / block));
  const h = Math.max(1, Math.round(rect.h / block));
  // Halve the size step by step: one big step would skip over thin letters.
  let steps = 0;
  while (w << (steps + 1) < rect.w && h << (steps + 1) < rect.h) steps++;
  let canvas = null;
  for (; steps >= 0; steps--) {
    const [next, ctx] = makeCanvas(w << steps, h << steps, { alpha: false }); // never see-through
    ctx.fillStyle = '#888';
    ctx.fillRect(0, 0, next.width, next.height);
    if (canvas) ctx.drawImage(canvas, 0, 0, next.width, next.height);
    else drawBase(ctx, base, rect, 0, 0, next.width, next.height);
    canvas = next;
  }
  blurCache.set(shape, canvas);
  return canvas;
}

export const textSize = (shape, scale) => [16, 24, 40][shape.size] * scale;

// `ctx` must be set up so that 0, 0 is the top-left corner of the joined page.
export function drawShape(ctx, shape, base) {
  const line = [2, 4, 8][shape.size] * base.scale;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = shape.color;
  ctx.lineWidth = line;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (shape.type === 'box') {
    const { x, y, w, h } = shapeRect(shape);
    ctx.strokeRect(x, y, w, h);
  } else if (shape.type === 'cover') {
    const { x, y, w, h } = shapeRect(shape);
    ctx.fillStyle = '#000';
    ctx.fillRect(x, y, w, h);
  } else if (shape.type === 'blur') {
    const { x, y, w, h } = shapeRect(shape);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(blurred(shape, base), x, y, w, h);
  } else if (shape.type === 'arrow') {
    const { x1, y1, x2, y2 } = shape;
    const length = Math.hypot(x2 - x1, y2 - y1);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.min(length, line * 4 + 4 * base.scale);
    ctx.translate(x2, y2);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-length, 0);
    ctx.lineTo(-head * 0.8, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-head, -head / 2);
    ctx.lineTo(-head, head / 2);
    ctx.fill();
  } else if (shape.type === 'text') {
    const size = textSize(shape, base.scale);
    ctx.font = `600 ${size}px ${FONT}`;
    ctx.textBaseline = 'top';
    // An outline keeps the text readable on any background.
    ctx.strokeStyle = shape.color.toLowerCase() === '#ffffff' ? '#000' : '#fff';
    ctx.lineWidth = size / 6;
    ctx.strokeText(shape.text, shape.x1, shape.y1);
    ctx.fillText(shape.text, shape.x1, shape.y1);
  }
  ctx.restore();
}

// ---------- page details ----------

function wrap(ctx, text, width, maxLines) {
  const lines = [''];
  for (const char of text) {
    if (lines.at(-1) && ctx.measureText(lines.at(-1) + char).width > width) {
      if (lines.length === maxLines) {
        lines[lines.length - 1] = `${lines.at(-1).slice(0, -1)}…`;
        break;
      }
      lines.push('');
    }
    lines[lines.length - 1] += char;
  }
  return lines;
}

// The strip above the image. Returns { canvas, words }, or null when it is turned off.
export function renderDetails(doc) {
  if (!doc.pageDetails) return null;
  const { scale } = doc.base;
  const width = doc.crop.w;
  const pad = Math.min(12 * scale, width * 0.05);
  const measure = makeCanvas(1, 1)[1];
  const { title, url, createdAt } = doc.capture;
  const when = new Date(createdAt).toLocaleString([], { dateStyle: 'long', timeStyle: 'long' });
  const lines = [];
  for (const [text, weight, size, color, maxLines] of [
    [title, 600, 15, '#1f2328', 2],
    [url, 400, 12, '#57606a', 12],
    [`Captured ${when}`, 400, 12, '#57606a', 3],
  ]) {
    if (!text) continue;
    const font = `${weight} ${size * scale}px ${FONT}`;
    measure.font = font;
    for (const line of wrap(measure, text, width - 2 * pad, maxLines)) {
      lines.push({ text: line, font, color, height: size * 1.45 * scale, width: measure.measureText(line).width });
    }
  }
  const height = Math.ceil(lines.reduce((sum, l) => sum + l.height, 2 * pad));
  const [canvas, ctx] = makeCanvas(width, height);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  const words = [];
  let y = pad;
  for (const line of lines) {
    ctx.font = line.font;
    ctx.fillStyle = line.color;
    ctx.fillText(line.text, pad, y + line.height / 2);
    words.push({ text: line.text, x: pad, y, w: line.width, h: line.height });
    y += line.height;
  }
  ctx.fillStyle = '#d0d7de';
  ctx.fillRect(0, height - Math.max(1, Math.round(scale)), width, Math.max(1, Math.round(scale)));
  return { canvas, words };
}

// ---------- the finished image ----------

function prepareOutput(doc) {
  const details = renderDetails(doc);
  const top = details?.canvas.height || 0;
  const { crop, base, shapes } = doc;
  const width = crop.w;
  const height = top + crop.h;
  const untouched = !top && !shapes.length && crop.w === base.width && crop.h === base.height;

  // Rows [y, y + h) as a new canvas.
  function strip(y, h) {
    const [canvas, ctx] = makeCanvas(width, h);
    if (y < top) ctx.drawImage(details.canvas, 0, -y);
    const from = Math.max(y, top);
    const rows = y + h - from;
    if (rows > 0) {
      const srcY = crop.y + from - top;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, from - y, width, rows);
      ctx.clip();
      ctx.translate(-crop.x, from - y - srcY);
      drawBase(ctx, base, { x: crop.x, y: srcY, w: width, h: rows }, crop.x, srcY, width, rows);
      for (const shape of shapes) drawShape(ctx, shape, base);
      ctx.restore();
    }
    return canvas;
  }

  // The image as one canvas, or several if it is too tall. Unedited pages need no copying.
  const partCount = untouched ? base.segments.length : Math.ceil(height / maxRows(width));
  const part = (i) => {
    if (untouched) return base.segments[i].canvas;
    const y = i * maxRows(width);
    return strip(y, Math.min(maxRows(width), height - y));
  };

  // Selectable words, in pixels of the finished image, without anything cropped or hidden.
  function words() {
    const hidden = shapes.filter((s) => s.type === 'blur' || s.type === 'cover').map(shapeRect);
    const out = [...(details?.words || [])];
    for (const [text, ...box] of doc.capture.words || []) {
      const [x, y, w, h] = box.map((n) => n * base.scale);
      const midX = x + w / 2;
      const midY = y + h / 2;
      if (midX < crop.x || midX > crop.x + crop.w || midY < crop.y || midY > crop.y + crop.h) continue;
      if (hidden.some((r) => x < r.x + r.w && x + w > r.x && y < r.y + r.h && y + h > r.y)) continue;
      out.push({ text, x: x - crop.x, y: y - crop.y + top, w, h });
    }
    return out;
  }

  return { width, height, scale: base.scale, strip, part, partCount, words };
}

export function outputSize(doc) {
  return { width: doc.crop.w, height: doc.crop.h + (renderDetails(doc)?.canvas.height || 0) };
}

export async function copyBlob(doc) {
  const output = prepareOutput(doc);
  if (output.partCount > 1) throw new Error('This page is too tall to copy as one image. Download it instead.');
  return canvasToBlob(output.part(0), 'image/png');
}

// ---------- PDF ----------

// Find a good row to end a PDF page that starts at y: the lowest blank band (rows
// identical to the one above, such as the gap between two lines of text) in the last
// part of the page. Falls back to the full page height, for example inside a photo.
function findPageBreak(output, y, rows) {
  if (y + rows >= output.height) return output.height;
  const searchRows = Math.floor(rows * BREAK_SEARCH);
  if (searchRows < 1) return y + rows;
  const top = y + rows - searchRows;
  const w = Math.min(500, output.width);
  const [, ctx] = makeCanvas(w, searchRows, { willReadFrequently: true });
  ctx.drawImage(output.strip(top, searchRows), 0, 0, w, searchRows);
  const px = ctx.getImageData(0, 0, w, searchRows).data;
  const rowBytes = w * 4;
  const minBand = Math.max(3, Math.round(BREAK_MIN_GAP_CSS_PX * output.scale));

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
  return y + rows;
}

async function renderPdf(output, { pdfLayout, jpgQuality, selectableText }, onStatus) {
  const natural = PT_PER_CSS_PX / output.scale;
  let pageW = output.width * natural;
  let pageH = null;
  let ptPerPx = natural;
  if (pdfLayout !== 'single') {
    [pageW, pageH] = PAPER[pdfLayout];
    ptPerPx = Math.min(natural, pageW / output.width); // shrink wide pages, don't blow up small areas
  }
  const rowsPerPage = Math.max(1, Math.min(Math.floor((pageH || MAX_PDF_PAGE_PT) / ptPerPx), maxRows(output.width)));
  const drawW = output.width * ptPerPx;
  const drawX = (pageW - drawW) / 2;
  const words = selectableText ? output.words() : [];

  const pages = [];
  for (let y = 0, h; y < output.height; y += h) {
    onStatus(`Building PDF page ${pages.length + 1}…`);
    h = findPageBreak(output, y, rowsPerPage) - y;
    const blob = await canvasToBlob(output.strip(y, h), 'image/jpeg', jpgQuality / 100);
    const drawH = h * ptPerPx;
    const start = y;
    pages.push({
      jpeg: new Uint8Array(await blob.arrayBuffer()),
      imgW: output.width,
      imgH: h,
      pageW,
      pageH: pageH || drawH,
      drawX,
      drawW,
      drawH,
      words: words
        .filter((word) => word.y + word.h / 2 >= start && word.y + word.h / 2 < start + h)
        .map((word) => ({
          text: word.text,
          x: drawX + word.x * ptPerPx,
          y: (word.y - start) * ptPerPx,
          w: word.w * ptPerPx,
          h: word.h * ptPerPx,
        })),
    });
  }
  return { blob: await buildPdf(pages), count: pages.length };
}

// ---------- export ----------

// format: 'png', 'jpg' or 'pdf'. `save(blob, filename)` stores each file.
// Resolves to a message for the user.
export async function exportFile(doc, format, settings, { onStatus = () => {}, save }) {
  const output = prepareOutput(doc);
  const name = buildFilename(settings.filenamePattern, doc.capture);
  if (format === 'pdf') {
    const { blob, count } = await renderPdf(output, settings, onStatus);
    await save(blob, `${name}.pdf`);
    return `Saved PDF (${count} page${count === 1 ? '' : 's'}).`;
  }
  const type = format === 'png' ? 'image/png' : 'image/jpeg';
  const label = format.toUpperCase();
  const many = output.partCount > 1;
  for (let i = 0; i < output.partCount; i++) {
    onStatus(`Encoding ${label}${many ? ` part ${i + 1} of ${output.partCount}` : ''}…`);
    const blob = await canvasToBlob(output.part(i), type, settings.jpgQuality / 100);
    await save(blob, many ? `${name} part${i + 1}.${format}` : `${name}.${format}`);
  }
  return many ? `Saved ${output.partCount} ${label} files (page too tall for one image).` : `Saved ${label}.`;
}
