// Injected into the page for "Pick an element" and "Hide parts first". Highlights what is
// under the mouse. Picking tells the service worker to capture window.__fpsTarget; hiding
// removes elements until the capture is done, when window.__fpsRestoreHidden() is called.
(() => {
  window.__fpsCancelSelection?.();
  window.__fpsRestoreHidden?.();

  const hidden = []; // [element, inline display value, its priority]
  window.__fpsRestoreHidden = () => {
    while (hidden.length) unhide();
  };

  function unhide() {
    const last = hidden.pop();
    if (!last) return;
    const [el, value, priority] = last;
    if (value) el.style.setProperty('display', value, priority);
    else el.style.removeProperty('display');
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }

  window.__fpsPick = (hiding) => {
    const host = document.createElement('div');
    host.style.cssText =
      'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;cursor:crosshair!important';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .box { position: absolute; display: none; box-sizing: border-box; border: 2px solid #1565c0; outline: 1px solid #fff;
          background: rgba(21, 101, 192, .2); pointer-events: none; }
        .hiding .box { border-color: #c62828; background: rgba(198, 40, 40, .2); }
        .panel { position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%); display: flex; flex-wrap: wrap;
          align-items: center; justify-content: center; gap: 6px 8px; box-sizing: border-box; width: max-content; max-width: 96%;
          padding: 8px 12px; border-radius: 6px; background: #1f2328; color: #fff; cursor: default;
          font: 13px/1.4 system-ui, "Segoe UI", sans-serif; box-shadow: 0 2px 10px rgba(0, 0, 0, .4); }
        button { padding: 5px 10px; border: 0; border-radius: 4px; background: #1565c0; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
        button.minor { background: #444c56; }
        button:disabled { opacity: .5; cursor: default; }
      </style>
      <div class="${hiding ? 'hiding' : ''}">
        <div class="box"></div>
        <div class="panel"><span></span></div>
      </div>`;
    const box = root.querySelector('.box');
    const panel = root.querySelector('.panel');

    let current = null;
    let inside = []; // smaller elements to go back to with the down arrow
    let mouse = null;

    const parentOf = (el) => {
      const r = el.getRootNode();
      return el.parentElement || (r instanceof ShadowRoot ? r.host : null);
    };
    const canUse = (el) => el && el !== document.documentElement && el !== document.body && el !== host;

    function elementAt(x, y) {
      host.style.setProperty('pointer-events', 'none', 'important');
      let el = document.elementFromPoint(x, y);
      for (let inner; el?.shadowRoot && (inner = el.shadowRoot.elementFromPoint(x, y)) && inner !== el; ) el = inner;
      host.style.removeProperty('pointer-events');
      return canUse(el) ? el : null;
    }

    function show() {
      const r = current?.isConnected ? current.getBoundingClientRect() : null;
      box.style.display = r ? 'block' : '';
      if (r) Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    }

    function follow() {
      if (!mouse) return;
      const el = elementAt(...mouse);
      if (el !== current) {
        current = el;
        inside = [];
      }
      show();
    }

    function close() {
      host.remove();
      removeEventListener('keydown', onKey, true);
      removeEventListener('scroll', follow, true);
      delete window.__fpsCancelSelection;
    }

    function cancel() {
      close();
      window.__fpsRestoreHidden();
    }

    // Wait until the page has been drawn without the overlay.
    function finish(message) {
      close();
      requestAnimationFrame(() =>
        requestAnimationFrame(() => setTimeout(() => chrome.runtime.sendMessage(message), 50))
      );
    }

    function use() {
      if (!current) return;
      if (!hiding) {
        window.__fpsTarget = current;
        finish({ type: 'element-picked' });
        return;
      }
      hidden.push([current, current.style.getPropertyValue('display'), current.style.getPropertyPriority('display')]);
      current.style.setProperty('display', 'none', 'important');
      undo.disabled = false;
      // Highlight nothing until the mouse moves, so a double-click doesn't hide what is behind.
      current = mouse = null;
      show();
    }

    function undoHide() {
      unhide();
      undo.disabled = !hidden.length;
      follow();
    }

    function onKey(e) {
      const isUndo = hiding && e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey);
      if (e.key === 'Escape') cancel();
      else if (isUndo) undoHide();
      else if (e.key === 'ArrowUp' && current && canUse(parentOf(current))) {
        inside.push(current);
        current = parentOf(current);
        show();
      } else if (e.key === 'ArrowDown' && inside.length) {
        current = inside.pop();
        show();
      } else if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }

    function addButton(text, action, className = '') {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.className = className;
      b.addEventListener('click', action);
      panel.append(b);
      return b;
    }

    let undo = null;
    panel.firstElementChild.textContent = hiding
      ? 'Click what you want to hide. Press ↑ for a larger part, ↓ for a smaller one.'
      : 'Click what you want to capture. Press ↑ for a larger part, ↓ for a smaller one.';
    if (hiding) {
      addButton('Capture entire page', () => finish({ type: 'hiding-done', mode: 'full' }));
      addButton('Visible part', () => finish({ type: 'hiding-done', mode: 'visible' }));
      undo = addButton('Undo', undoHide, 'minor');
      undo.disabled = true;
    }
    addButton('Cancel', cancel, 'minor');

    host.addEventListener('pointermove', (e) => {
      if (mouse && e.clientX === mouse[0] && e.clientY === mouse[1]) return; // keep an arrow-key choice
      mouse = [e.clientX, e.clientY];
      follow();
    });
    host.addEventListener('click', use);
    // Using the panel must not choose what is behind it.
    panel.addEventListener('click', (e) => e.stopPropagation());
    panel.addEventListener('pointermove', (e) => {
      e.stopPropagation();
      current = mouse = null;
      show();
    });
    // The overlay is in the way of boxes that scroll by themselves, so scroll those by hand.
    host.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey) return;
        const by = e.deltaY * [1, 16, innerHeight][e.deltaMode];
        for (let el = elementAt(e.clientX, e.clientY); canUse(el); el = parentOf(el)) {
          if (!/auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) continue;
          const before = el.scrollTop;
          el.scrollTop += by;
          if (el.scrollTop === before) continue;
          e.preventDefault();
          return;
        }
      },
      { passive: false }
    );

    addEventListener('keydown', onKey, true);
    addEventListener('scroll', follow, true);
    window.__fpsCancelSelection = cancel;
    document.documentElement.appendChild(host);
  };
})();
