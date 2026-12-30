// Crop and markup on the preview page. The page picture itself is never changed: shapes are
// drawn on a canvas that covers only the part in view, using the same code as the export.
import { drawShape, renderDetails, textSize } from '../lib/render.js';

const MIN_DRAG_CSS_PX = 4;
const OVERLAY_MARGIN = 300; // drawn beyond the window, so scrolling shows no gaps

export function createEditor(doc, { onChange }) {
  const $ = (id) => document.getElementById(id);
  const main = $('viewport');
  const stage = $('stage');
  const sheet = $('sheet');
  const overlay = $('overlay');
  const ctx = overlay.getContext('2d');
  const textInput = $('text-input');
  const toolButtons = [...document.querySelectorAll('[data-tool]')];

  let tool = null;
  let draft = null; // the shape or crop being drawn
  let zoom = 1; // window pixels per image pixel
  let history = [{ crop: doc.crop, shapes: doc.shapes }];
  let step = 0;

  for (const seg of doc.base.segments) $('preview').appendChild(seg.canvas);

  // ---------- drawing ----------

  function layout() {
    const { base, crop } = doc;
    const available = main.clientWidth - 40;
    zoom = Math.min(1 / base.scale, available / crop.w);
    stage.style.width = `${crop.w * zoom}px`;
    stage.style.height = `${crop.h * zoom}px`;
    sheet.style.left = `${-crop.x * zoom}px`;
    sheet.style.top = `${-crop.y * zoom}px`;
    for (const seg of base.segments) {
      seg.canvas.style.width = `${base.width * zoom}px`;
      seg.canvas.style.height = `${seg.height * zoom}px`;
    }
    const details = renderDetails(doc);
    $('details').replaceChildren(...(details ? [details.canvas] : []));
    if (details) details.canvas.style.width = `${crop.w * zoom}px`;
    draw();
  }

  function draw() {
    const { crop } = doc;
    const box = stage.getBoundingClientRect();
    // The visible part of the stage, in window pixels from the stage's top-left corner.
    const top = Math.max(0, -box.top - OVERLAY_MARGIN);
    const bottom = Math.min(box.height, innerHeight - box.top + OVERLAY_MARGIN);
    const active = tool || draft || doc.shapes.length;
    overlay.hidden = !active || bottom <= top;
    if (overlay.hidden) return;
    const ratio = devicePixelRatio;
    const width = Math.ceil(box.width * ratio);
    const height = Math.ceil((bottom - top) * ratio);
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
    overlay.style.width = `${width / ratio}px`;
    overlay.style.height = `${height / ratio}px`;
    overlay.style.left = `${crop.x * zoom}px`;
    overlay.style.top = `${crop.y * zoom + top}px`;

    const k = zoom * ratio;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.setTransform(k, 0, 0, k, -crop.x * k, -crop.y * k - top * ratio);
    for (const shape of doc.shapes) drawShape(ctx, shape, doc.base);
    if (!draft) return;
    if (draft.type !== 'crop') {
      drawShape(ctx, draft, doc.base);
      return;
    }
    const r = cropRect(draft);
    ctx.fillStyle = 'rgba(0, 0, 0, .5)';
    ctx.beginPath();
    ctx.rect(crop.x, crop.y, crop.w, crop.h);
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.fill('evenodd');
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 1 / zoom;
    ctx.strokeRect(r.x, r.y, r.w, r.h);
  }

  let drawQueued = false;
  function queueDraw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      draw();
    });
  }

  // ---------- history ----------

  function showState() {
    ({ crop: doc.crop, shapes: doc.shapes } = history[step]);
    $('undo').disabled = step === 0;
    $('redo').disabled = step === history.length - 1;
    $('reset').disabled = step === 0;
    layout();
    onChange();
  }

  function commit(change) {
    history = [...history.slice(0, step + 1), { crop: doc.crop, shapes: doc.shapes, ...change }];
    step = history.length - 1;
    showState();
  }

  function go(to) {
    if (to < 0 || to >= history.length) return;
    finishText();
    step = to;
    showState();
  }

  // ---------- tools ----------

  const HINTS = {
    crop: 'Drag over the part to keep.',
    arrow: 'Drag from the start of the arrow to its point.',
    box: 'Drag to draw a box.',
    text: 'Click where the text should go, type it, then press Enter.',
    step: 'Click to add the next number.',
    highlight: 'Drag over what to highlight.',
    pen: 'Drag to draw freely.',
    blur: 'Drag over what to blur. For passwords and other secrets, Black out is safer.',
    cover: 'Drag over what to black out.',
  };

  // The highlighter keeps its own colour, because the other tools' red would hide text.
  const colors = { highlight: '#ffeb3b', other: $('color').value };
  const colorKey = () => (tool === 'highlight' ? 'highlight' : 'other');
  $('color').addEventListener('input', () => (colors[colorKey()] = $('color').value));

  function setTool(next) {
    finishText();
    tool = next === tool ? null : next;
    $('color').value = colors[colorKey()];
    draft = null;
    toolButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === tool)));
    overlay.classList.toggle('active', !!tool);
    $('tool-hint').textContent = HINTS[tool] || '';
    draw();
  }

  const style = () => ({ color: $('color').value, size: Number($('size').value) });

  function toImage(e) {
    const { crop } = doc;
    const box = stage.getBoundingClientRect();
    const clamp = (v, max) => Math.min(Math.max(v, 0), max);
    return {
      x: crop.x + clamp((e.clientX - box.left) / zoom, crop.w),
      y: crop.y + clamp((e.clientY - box.top) / zoom, crop.h),
    };
  }

  function cropRect({ x1, y1, x2, y2 }) {
    const x = Math.round(Math.min(x1, x2));
    const y = Math.round(Math.min(y1, y2));
    return { x, y, w: Math.round(Math.max(x1, x2)) - x, h: Math.round(Math.max(y1, y2)) - y };
  }

  overlay.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !tool) return;
    e.preventDefault(); // keeps the focus where it is
    const { x, y } = toImage(e);
    if (tool === 'text') {
      const wasTyping = !textInput.hidden;
      finishText();
      if (!wasTyping) startText(x, y);
      return;
    }
    overlay.setPointerCapture(e.pointerId);
    draft = { type: tool, x1: x, y1: y, x2: x, y2: y, ...style() };
    if (tool === 'pen') draft.points = [[x, y]];
    if (tool === 'step') draft.number = 1 + Math.max(0, ...doc.shapes.map((s) => (s.type === 'step' ? s.number : 0)));
  });

  // The shape being drawn, with the mouse now at `e`.
  function dragTo(e) {
    const { x, y } = toImage(e);
    if (draft.type === 'pen') {
      const events = e.getCoalescedEvents?.() || [];
      for (const { x: px, y: py } of (events.length ? events : [e]).map(toImage)) draft.points.push([px, py]);
      return draft;
    }
    if (draft.type === 'step') return { ...draft, x1: x, y1: y };
    return { ...draft, x2: x, y2: y }; // a new object, so the blur is worked out again
  }

  function isBigEnough(shape) {
    if (shape.type === 'step') return true;
    if (shape.type === 'pen') {
      const [x, y] = shape.points[0];
      return shape.points.some(([a, b]) => Math.hypot(a - x, b - y) * zoom >= MIN_DRAG_CSS_PX);
    }
    const w = Math.abs(shape.x2 - shape.x1) * zoom;
    const h = Math.abs(shape.y2 - shape.y1) * zoom;
    return shape.type === 'arrow' ? Math.hypot(w, h) >= MIN_DRAG_CSS_PX : Math.min(w, h) >= MIN_DRAG_CSS_PX;
  }

  overlay.addEventListener('pointermove', (e) => {
    if (!draft) return;
    draft = dragTo(e);
    queueDraw();
  });

  overlay.addEventListener('pointerup', (e) => {
    if (!draft) return;
    const shape = dragTo(e);
    draft = null;
    if (!isBigEnough(shape)) {
      draw();
    } else if (shape.type === 'crop') {
      setTool(null);
      commit({ crop: cropRect(shape) });
    } else {
      commit({ shapes: [...doc.shapes, shape] });
    }
  });

  overlay.addEventListener('pointercancel', () => {
    draft = null;
    draw();
  });

  // ---------- text ----------

  let textAt = null;

  function startText(x, y) {
    textAt = { x, y, ...style() };
    const size = textSize(textAt, doc.base.scale) * zoom;
    Object.assign(textInput.style, {
      left: `${(x - doc.crop.x) * zoom}px`,
      top: `${(y - doc.crop.y) * zoom}px`,
      fontSize: `${size}px`,
      color: textAt.color,
    });
    textInput.value = '';
    textInput.hidden = false;
    textInput.focus();
  }

  function finishText(keep = true) {
    if (textInput.hidden) return;
    const text = textInput.value.trim();
    const { x, y, color, size } = textAt;
    textInput.hidden = true;
    if (keep && text) commit({ shapes: [...doc.shapes, { type: 'text', x1: x, y1: y, text, color, size }] });
  }

  textInput.addEventListener('blur', () => finishText());
  textInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // Ctrl+Z here undoes typing
    if (e.key === 'Enter' && !e.isComposing) finishText();
    if (e.key === 'Escape') finishText(false);
  });

  // ---------- wiring ----------

  toolButtons.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('undo').addEventListener('click', () => go(step - 1));
  $('redo').addEventListener('click', () => go(step + 1));
  $('reset').addEventListener('click', () => {
    setTool(null);
    history.length = 1;
    go(0);
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && tool) setTool(null);
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'z') go(step + (e.shiftKey ? 1 : -1));
    else if (key === 'y') go(step + 1);
    else return;
    e.preventDefault();
  });
  addEventListener('scroll', queueDraw, { passive: true });
  addEventListener('resize', queueDraw);
  // Also catches a scrollbar appearing, which a window resize event doesn't.
  let lastWidth = main.clientWidth;
  new ResizeObserver(() => {
    if (main.clientWidth === lastWidth) return;
    lastWidth = main.clientWidth;
    layout();
  }).observe(main);

  toolButtons.forEach((b) => (b.disabled = false));
  showState();

  return { layout, finishText };
}
