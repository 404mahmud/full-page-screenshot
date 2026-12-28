// Injected into the page being captured. Exposes window.__fpsHelper, which the
// service worker drives step by step: prepare -> scrollTo (repeated) -> restore.
// cancel() can be called at any time to cut the waiting short.
(() => {
  const STYLE_ID = '__fps-style';
  const SCROLLER_ATTR = 'data-fps-scroller';
  const PRELOAD_MAX_STEPS = 120; // same limit as MAX_CAPTURES in background.js
  const IMAGE_WAIT_MS = 1500;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextPaint = () =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, 200); // rAF can stall; don't hang forever
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          clearTimeout(t);
          resolve();
        })
      );
    });

  let state = null;

  function isScrollableOverflow(value) {
    return value === 'auto' || value === 'scroll' || value === 'overlay';
  }

  function windowScrolls() {
    const se = document.scrollingElement || document.documentElement;
    const htmlOverflow = getComputedStyle(document.documentElement).overflowY;
    const bodyOverflow = document.body ? getComputedStyle(document.body).overflowY : 'visible';
    const blocked = ['hidden', 'clip'];
    if (blocked.includes(htmlOverflow) || blocked.includes(bodyOverflow)) return false;
    return se.scrollHeight > window.innerHeight + 2;
  }

  // For app-style pages where the window doesn't scroll, find the biggest scrolling box.
  function findScrollableElement() {
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < 100) continue;
      if (!isScrollableOverflow(getComputedStyle(el).overflowY)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
      const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      const area = w * h;
      if (area > bestArea) {
        best = el;
        bestArea = area;
      }
    }
    return best;
  }

  function getScroll() {
    return state.el ? state.el.scrollTop : window.scrollY;
  }

  function setScroll(y) {
    if (state.el) state.el.scrollTop = y;
    else window.scrollTo(0, y);
  }

  function getTotalHeight() {
    if (state.el) return state.el.scrollHeight;
    const se = document.scrollingElement || document.documentElement;
    return Math.max(se.scrollHeight, document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
  }

  function getCrop() {
    if (state.el) {
      const r = state.el.getBoundingClientRect();
      const x = Math.max(0, r.left + state.el.clientLeft);
      const y = Math.max(0, r.top + state.el.clientTop);
      return {
        x,
        y,
        w: Math.min(state.el.clientWidth, innerWidth - x),
        h: Math.min(state.el.clientHeight, innerHeight - y),
      };
    }
    return { x: 0, y: 0, w: document.documentElement.clientWidth || innerWidth, h: innerHeight };
  }

  function* allElements(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* allElements(el.shadowRoot);
    }
  }

  // Set inline styles, remembering the page's own values for restore().
  function override(el, styles) {
    const saved = Object.keys(styles).map((prop) => [
      prop,
      el.style.getPropertyValue(prop),
      el.style.getPropertyPriority(prop),
    ]);
    state.overrides.push({ el, saved });
    for (const [prop, value] of Object.entries(styles)) el.style.setProperty(prop, value, 'important');
  }

  // Sticky elements go back to their natural place, so each appears exactly once.
  // Fixed ones are kept in the first frame only. Runs before every frame, because
  // many pages show a header or chat button only after scrolling.
  function tameFloating(isFirstFrame) {
    const sticky = [];
    const fixed = [];
    for (const el of allElements(document.body || document.documentElement)) {
      const pos = getComputedStyle(el).position;
      if (pos !== 'sticky' && pos !== 'fixed') continue;
      if (state.el && el.contains(state.el)) continue; // holds the scrolling box itself
      if (pos === 'sticky') sticky.push(el);
      else if (!isFirstFrame && !state.hidden.has(el)) {
        const r = el.getBoundingClientRect();
        if (r.width >= innerWidth * 0.9 && r.height >= innerHeight * 0.9) continue; // full-screen backdrop
        fixed.push(el);
      }
    }
    for (const el of sticky) {
      override(el, { position: 'relative', top: 'auto', bottom: 'auto', left: 'auto', right: 'auto' });
    }
    for (const el of fixed) {
      state.hidden.add(el);
      // opacity also hides children that set their own visibility
      override(el, { opacity: '0', transition: 'none', animation: 'none' });
    }
  }

  // Give images on screen a moment to finish loading.
  async function waitForImages() {
    const pending = [...document.images].filter((img) => {
      if (img.complete) return false;
      const r = img.getBoundingClientRect();
      return r.width > 0 && r.bottom > 0 && r.top < innerHeight;
    });
    const end = Date.now() + IMAGE_WAIT_MS;
    while (!state.cancelled && Date.now() < end && pending.some((img) => !img.complete)) await sleep(50);
  }

  window.__fpsHelper = {
    cancel() {
      if (state) state.cancelled = true;
    },

    async prepare() {
      state = {
        el: null,
        origWindowY: window.scrollY,
        origElY: 0,
        hidden: new Set(),
        overrides: [],
        cancelled: false,
      };

      if (!windowScrolls()) {
        const el = findScrollableElement();
        if (el) {
          state.el = el;
          state.origElY = el.scrollTop;
          el.setAttribute(SCROLLER_ATTR, '');
        }
      }

      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = `
        html, body, [${SCROLLER_ATTR}] { scroll-behavior: auto !important; scrollbar-width: none !important; }
        html::-webkit-scrollbar, body::-webkit-scrollbar, [${SCROLLER_ATTR}]::-webkit-scrollbar { display: none !important; }
      `;
      (document.head || document.documentElement).appendChild(style);

      // Scroll through the page once so lazy-loaded images and content load.
      const viewport = getCrop().h;
      for (let i = 0; i < PRELOAD_MAX_STEPS && !state.cancelled; i++) {
        setScroll(getScroll() + viewport);
        await sleep(90);
        if (getScroll() + viewport >= getTotalHeight() - 1) break;
      }
      setScroll(0);
      await sleep(300);
      await nextPaint();

      return {
        innerWidth: window.innerWidth,
        pixelRatio: window.devicePixelRatio,
        crop: getCrop(),
        totalHeight: getTotalHeight(),
        mode: state.el ? 'element' : 'window',
      };
    },

    async scrollTo(y, isFirstFrame) {
      setScroll(y);
      await nextPaint();
      await sleep(120);
      await waitForImages();
      tameFloating(isFirstFrame);
      setScroll(y); // in case the layout moved
      await nextPaint();
      return getScroll();
    },

    restore() {
      if (!state) return;
      for (const { el, saved } of state.overrides.reverse()) {
        for (const [prop, value, priority] of saved) {
          if (value) el.style.setProperty(prop, value, priority);
          else el.style.removeProperty(prop);
        }
        if (el.getAttribute('style') === '') el.removeAttribute('style');
      }
      document.getElementById(STYLE_ID)?.remove();
      if (state.el) {
        state.el.scrollTop = state.origElY;
        state.el.removeAttribute(SCROLLER_ATTR);
      }
      window.scrollTo(0, state.origWindowY);
      state = null;
    },
  };
})();
