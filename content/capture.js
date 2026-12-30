// Injected into the page being captured. Exposes window.__fpsHelper, which the
// service worker drives step by step: prepare -> scrollTo (repeated) -> restore.
// cancel() can be called at any time to cut the waiting short.
// measureScreen() and collectContent() also work on their own, without prepare().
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
    if (state.pinned) return;
    if (state.el) state.el.scrollTop = y;
    else window.scrollTo(state.x, y);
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

  // ---------- capturing one element ----------

  const parentOf = (el) => {
    const root = el.getRootNode();
    return el.assignedSlot || el.parentElement || (root instanceof ShadowRoot ? root.host : null);
  };

  const scrollsInside = (el) =>
    el !== document.body &&
    el !== document.documentElement &&
    el.scrollHeight > el.clientHeight + 2 &&
    isScrollableOverflow(getComputedStyle(el).overflowY);

  // Decide what to scroll so that every part of the picked element comes into view.
  function aimAt(target) {
    if (scrollsInside(target) && target.clientHeight <= innerHeight) {
      state.el = target; // a scrolling box: capture everything in it
    } else {
      state.target = target;
      for (let el = target; el; el = parentOf(el)) {
        if (el !== target && scrollsInside(el)) {
          state.el = el;
          break;
        }
        if (getComputedStyle(el).position === 'fixed') {
          state.pinned = true; // part of a pop-up that doesn't move with the page
          break;
        }
      }
    }
    if (!state.pinned) {
      (state.el || target).scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      state.x = window.scrollX;
    }
  }

  // Where the picked element starts, as a scroll position.
  const targetTop = () => state.target.getBoundingClientRect().top - getCrop().y + getScroll();

  function measureTarget() {
    const area = getCrop();
    const r = state.target.getBoundingClientRect();
    const x = Math.max(area.x, r.left);
    const w = Math.min(area.x + area.w, r.right) - x;
    if (w < 1 || r.height < 1) return null;
    return { crop: { x, y: area.y, w, h: area.h }, totalHeight: r.height };
  }

  function* allElements(root) {
    for (const el of root.querySelectorAll('*')) {
      yield el;
      if (el.shadowRoot) yield* allElements(el.shadowRoot);
    }
  }

  function holds(el, inner) {
    for (let e = inner; e; e = parentOf(e)) if (e === el) return true;
    return false;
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
      if (pos === 'fixed' && state.target && holds(el, state.target)) continue;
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

  // ---------- text, links and page-break hints, for PDFs ----------

  // How bad it is to end a PDF page inside each kind of element.
  const KEEP_TOGETHER = [
    ['h1, h2, h3, h4, h5, h6', 4],
    ['img, svg, video, canvas, iframe', 4],
    ['figure', 3],
    ['tr', 2],
    ['p, li, pre, blockquote, dt, dd', 1],
  ];
  const KEEP_SELECTOR = KEEP_TOGETHER.map(([selector]) => selector).join(', ');
  const blockIds = new WeakMap();
  let lastBlockId = 0;

  // The parts of the page a link covers, including pictures that stick out of its line.
  function linkRects(link) {
    const rects = [];
    for (const el of [link, ...link.querySelectorAll('img, svg, video, canvas')]) {
      for (const { left, top, right, bottom } of el.getClientRects()) {
        const near = rects.find((r) => left < r.right && right > r.left && top < r.bottom && bottom > r.top);
        if (!near) {
          rects.push({ left, top, right, bottom });
          continue;
        }
        near.left = Math.min(near.left, left);
        near.top = Math.min(near.top, top);
        near.right = Math.max(near.right, right);
        near.bottom = Math.max(near.bottom, bottom);
      }
    }
    return rects;
  }

  // The part of the screen where an element can show, given its scrolling and cropping parents.
  function visibleArea(el, screen, cache) {
    if (!el) return screen;
    if (cache.has(el)) return cache.get(el);
    const style = getComputedStyle(el);
    let parent = parentOf(el);
    if (style.position === 'fixed') parent = null;
    else if (style.position === 'absolute') parent = el.offsetParent;
    let area = visibleArea(parent, screen, cache);
    const clips = style.overflowX !== 'visible' || style.overflowY !== 'visible';
    if (clips && style.display !== 'inline' && el !== document.body && el !== document.documentElement) {
      const r = el.getBoundingClientRect();
      area = {
        left: Math.max(area.left, r.left),
        top: Math.max(area.top, r.top),
        right: Math.min(area.right, r.right),
        bottom: Math.min(area.bottom, r.bottom),
      };
    }
    cache.set(el, area);
    return area;
  }

  function matchCase(text, transform) {
    if (transform === 'uppercase') return text.toUpperCase();
    if (transform === 'lowercase') return text.toLowerCase();
    if (transform === 'capitalize') return text.replace(/^\p{L}/u, (c) => c.toUpperCase());
    return text;
  }

  // Split a word that wraps over several lines, as Chinese and Japanese text does.
  function* wordPieces(node, start, end, range) {
    range.setStart(node, start);
    range.setEnd(node, end);
    const rects = range.getClientRects();
    if (rects.length === 1) yield { text: node.data.slice(start, end), rect: rects[0] };
    if (rects.length < 2) return;
    let line = null;
    for (let i = start; i < end; ) {
      const char = String.fromCodePoint(node.data.codePointAt(i));
      range.setStart(node, i);
      range.setEnd(node, i + char.length);
      i += char.length;
      const r = range.getBoundingClientRect();
      if (!r.width) {
        if (line) line.text += char; // part of the character before it
        continue;
      }
      if (line && Math.abs(r.top - line.rect.top) < r.height / 2) {
        line.text += char;
        line.rect.left = Math.min(line.rect.left, r.left);
        line.rect.right = Math.max(line.rect.right, r.right);
      } else {
        if (line) yield line;
        line = { text: char, rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom } };
      }
    }
    if (line) yield line;
  }

  window.__fpsHelper = {
    measureScreen() {
      return {
        innerWidth: window.innerWidth,
        pixelRatio: window.devicePixelRatio,
        crop: { x: 0, y: 0, w: document.documentElement.clientWidth || innerWidth, h: innerHeight },
      };
    },

    // What is now on screen inside `crop`, in the coordinates of the finished image, whose
    // row `offsetY` is at the top of `crop`:
    //   words  [text, x, y, width, height]
    //   links  [address, x, y, width, height]
    //   blocks [id, weight, top, bottom]: elements a PDF page should not end in
    collectContent(crop, offsetY, want) {
      const words = [];
      const links = [];
      const blocks = [];
      const cache = new Map();
      const range = document.createRange();
      const round = (n) => Math.round(n * 10) / 10;
      const screen = { left: crop.x, top: crop.y, right: crop.x + crop.w, bottom: crop.y + crop.h };
      for (const el of allElements(document.body || document.documentElement)) {
        const nodes = want.text
          ? [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && /\S/.test(n.data))
          : [];
        const isLink = want.links && el.localName === 'a' && /^(https?|mailto|tel):/i.test(el.href);
        const isBlock = el.matches(KEEP_SELECTOR);
        if (!nodes.length && !isLink && !isBlock) continue;
        if (/^(script|style|noscript|textarea)$/i.test(el.tagName)) continue;
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
        const area = visibleArea(el, screen, cache);
        if (area.right <= area.left || area.bottom <= area.top) continue;
        if (isBlock) {
          const r = el.getBoundingClientRect();
          if (r.height > 8 && r.bottom > area.top && r.top < area.bottom && r.right > area.left && r.left < area.right) {
            if (!blockIds.has(el)) blockIds.set(el, ++lastBlockId);
            const heading = /^h[1-6]$/.test(el.localName);
            blocks.push([
              blockIds.get(el),
              KEEP_TOGETHER.find(([selector]) => el.matches(selector))[1],
              round(r.top - crop.y + offsetY),
              // A heading also belongs with the first lines below it.
              round(r.bottom - crop.y + offsetY + (heading ? Math.max(40, r.height * 1.5) : 0)),
            ]);
          }
        }
        if (isLink) {
          for (const r of linkRects(el)) {
            const left = Math.max(r.left, area.left);
            const top = Math.max(r.top, area.top);
            const w = Math.min(r.right, area.right) - left;
            const h = Math.min(r.bottom, area.bottom) - top;
            if (w < 2 || h < 2) continue;
            links.push([el.href, round(left - crop.x), round(top - crop.y + offsetY), round(w), round(h)]);
          }
        }
        if (!nodes.length) continue;
        const transform = getComputedStyle(el).textTransform;
        for (const node of nodes) {
          range.selectNodeContents(node);
          const whole = range.getBoundingClientRect();
          if (whole.bottom < area.top || whole.top > area.bottom) continue;
          for (const match of node.data.matchAll(/\S+/g)) {
            for (const { text, rect } of wordPieces(node, match.index, match.index + match[0].length, range)) {
              const midX = (rect.left + rect.right) / 2;
              const midY = (rect.top + rect.bottom) / 2;
              if (midX < area.left || midX > area.right || midY < area.top || midY >= area.bottom) continue;
              words.push([
                matchCase(text, transform),
                round(rect.left - crop.x),
                round(rect.top - crop.y + offsetY),
                round(rect.right - rect.left),
                round(rect.bottom - rect.top),
              ]);
            }
          }
        }
      }
      return { words, links, blocks };
    },

    cancel() {
      if (state) state.cancelled = true;
    },

    // `picked`: capture only the element chosen with content/pick.js.
    async prepare(picked) {
      const target = picked ? window.__fpsTarget : null;
      delete window.__fpsTarget;
      if (picked && !target?.isConnected) return null;
      state = {
        el: null, // the box that scrolls, if it isn't the window
        target: null, // the picked element
        picked,
        pinned: false, // nothing to scroll
        x: 0,
        origWindowX: window.scrollX,
        origWindowY: window.scrollY,
        origElY: 0,
        hidden: new Set(),
        overrides: [],
        cancelled: false,
      };

      if (target) aimAt(target);
      else if (!windowScrolls()) state.el = findScrollableElement();
      if (state.el) {
        state.origElY = state.el.scrollTop;
        state.el.setAttribute(SCROLLER_ATTR, '');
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
      const contentEnd = () =>
        state.target ? targetTop() + state.target.getBoundingClientRect().height : getTotalHeight();
      if (state.target) setScroll(targetTop());
      for (let i = 0; i < PRELOAD_MAX_STEPS && !state.cancelled; i++) {
        setScroll(getScroll() + viewport);
        await sleep(90);
        if (state.pinned || getScroll() + viewport >= contentEnd() - 1) break;
      }
      setScroll(0);
      if (state.target) {
        tameFloating(false); // may move the element, so before measuring
        setScroll(targetTop());
      }
      await sleep(300);
      await nextPaint();
      const only = state.target ? measureTarget() : {};
      if (!only) return null;

      return {
        innerWidth: window.innerWidth,
        pixelRatio: window.devicePixelRatio,
        crop: getCrop(),
        totalHeight: getTotalHeight(),
        ...only,
      };
    },

    // Resolves to the row of the finished image that is now at the top of the crop. It is
    // negative when a picked element can't be scrolled up to the top.
    async scrollTo(y, isFirstFrame) {
      const start = () => (state.target ? targetTop() : 0);
      setScroll(start() + y);
      await nextPaint();
      await sleep(120);
      await waitForImages();
      tameFloating(isFirstFrame && !state.picked);
      setScroll(start() + y); // in case the layout moved
      await nextPaint();
      return getScroll() - start();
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
      window.scrollTo({ left: state.origWindowX, top: state.origWindowY, behavior: 'instant' });
      state = null;
    },
  };
})();
