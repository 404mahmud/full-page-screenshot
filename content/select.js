// Injected into the page for "Select area". Lets the user drag a box, then tells the
// service worker where it is. Removes itself before the screenshot is taken.
(() => {
  window.__fpsCancelSelection?.();

  const MIN_SIZE = 5;
  const host = document.createElement('div');
  host.style.cssText =
    'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important;touch-action:none!important';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      .dim { position: absolute; inset: 0; background: rgba(0, 0, 0, .35); }
      .box { position: absolute; display: none; box-sizing: border-box; border: 1px solid #fff; outline: 1px solid #1565c0; }
      .size, .hint { position: absolute; padding: 4px 8px; border-radius: 4px; background: #1f2328; color: #fff;
        font: 13px/1.4 system-ui, "Segoe UI", sans-serif; white-space: nowrap; pointer-events: none; }
      .size { display: none; }
      .hint { top: 16px; left: 50%; transform: translateX(-50%); }
    </style>
    <div class="dim"></div><div class="box"></div><div class="size"></div>
    <div class="hint">Drag to select an area. Press Esc to cancel.</div>`;
  const [dim, box, size, hint] = ['.dim', '.box', '.size', '.hint'].map((s) => root.querySelector(s));

  let start = null;

  function currentRect(e) {
    const clamp = (v, max) => Math.min(Math.max(v, 0), max);
    const right = document.documentElement.clientWidth || innerWidth;
    const x = clamp(e.clientX, right);
    const y = clamp(e.clientY, innerHeight);
    return { x: Math.min(x, start.x), y: Math.min(y, start.y), w: Math.abs(x - start.x), h: Math.abs(y - start.y) };
  }

  function draw({ x, y, w, h }) {
    Object.assign(box.style, { display: 'block', left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    // Cut the box out of the dark layer.
    dim.style.clipPath = `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0ZM${x} ${y}h${w}v${h}h${-w}Z")`;
    size.textContent = `${Math.round(w)} × ${Math.round(h)}`;
    Object.assign(size.style, { display: 'block', left: `${x}px`, top: `${y > 34 ? y - 30 : y + 6}px` });
  }

  function close() {
    host.remove();
    removeEventListener('keydown', onKey, true);
    delete window.__fpsCancelSelection;
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  }

  host.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    host.setPointerCapture(e.pointerId);
    hint.style.display = 'none';
    start = { x: e.clientX, y: e.clientY };
  });
  host.addEventListener('pointermove', (e) => start && draw(currentRect(e)));
  host.addEventListener('pointercancel', close);
  host.addEventListener('pointerup', (e) => {
    if (!start) return;
    const rect = currentRect(e);
    if (rect.w < MIN_SIZE || rect.h < MIN_SIZE) {
      // a click, not a drag: start again
      start = null;
      dim.style.clipPath = box.style.display = size.style.display = '';
      hint.style.display = '';
      return;
    }
    close();
    // Wait until the page has been drawn without the overlay.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => setTimeout(() => chrome.runtime.sendMessage({ type: 'area-selected', rect }), 50))
    );
  });

  addEventListener('keydown', onKey, true);
  window.__fpsCancelSelection = close;
  document.documentElement.appendChild(host);
})();
