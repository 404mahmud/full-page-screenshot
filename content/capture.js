// Injected into the page being captured. Exposes window.__fpsHelper, which the
// service worker drives step by step: prepare -> scrollTo (repeated) -> hideFixed -> restore.
(() => {
  const STYLE_ID = '__fps-style';
  const SCROLLER_ATTR = 'data-fps-scroller';
  const PRELOAD_MAX_STEPS = 40;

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

  window.__fpsHelper = {
    async prepare() {
      state = {
        el: null,
        origWindowY: window.scrollY,
        origElY: 0,
        hidden: [],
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
      for (let i = 0; i < PRELOAD_MAX_STEPS; i++) {
        setScroll(getScroll() + viewport);
        await sleep(90);
        if (getScroll() + viewport >= getTotalHeight() - 1) break;
      }
      setScroll(0);
      await sleep(300);
      await nextPaint();

      return {
        innerWidth: window.innerWidth,
        crop: getCrop(),
        totalHeight: getTotalHeight(),
        mode: state.el ? 'element' : 'window',
      };
    },

    async scrollTo(y) {
      setScroll(y);
      await nextPaint();
      await sleep(120);
      return getScroll();
    },

    // Hide position:fixed / sticky elements so they don't repeat in every slice.
    hideFixed() {
      const vw = innerWidth;
      const vh = innerHeight;
      for (const el of document.querySelectorAll('body *')) {
        const pos = getComputedStyle(el).position;
        if (pos !== 'fixed' && pos !== 'sticky') continue;
        if (state.el && el.contains(state.el)) continue; // would hide the page itself
        const r = el.getBoundingClientRect();
        if (pos === 'fixed' && r.width >= vw * 0.9 && r.height >= vh * 0.9) continue; // full-screen backdrop/layout
        state.hidden.push({
          el,
          value: el.style.getPropertyValue('visibility'),
          priority: el.style.getPropertyPriority('visibility'),
        });
        el.style.setProperty('visibility', 'hidden', 'important');
      }
    },

    restore() {
      if (!state) return;
      for (const { el, value, priority } of state.hidden) {
        if (value) el.style.setProperty('visibility', value, priority);
        else el.style.removeProperty('visibility');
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
