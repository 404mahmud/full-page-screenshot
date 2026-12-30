// Runs the unpacked extension in headless Chrome with a temporary profile (not yours).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function until(fn, what, timeout = 20_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
}

// allSites: run a copy that already has the access the popup asks for to capture several tabs,
// because that question can't be answered in a test.
export async function launch({ scale = 1, width = 900, height = 700, allSites = false } = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'fps-test-'));
  // Files saved by the extension end up in this temporary folder. Set as a normal preference,
  // because the DevTools download setting makes Chrome ignore the file names.
  const downloads = path.join(work, 'downloads');
  fs.mkdirSync(downloads);
  fs.mkdirSync(path.join(work, 'profile/Default'), { recursive: true });
  fs.writeFileSync(
    path.join(work, 'profile/Default/Preferences'),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } })
  );
  const chrome = spawn(
    CHROME,
    [
      '--headless=new', `--user-data-dir=${path.join(work, 'profile')}`, '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check',
      `--window-size=${width},${height}`, `--force-device-scale-factor=${scale}`,
      '--host-resolver-rules=MAP api.github.com ~NOTFOUND', // tests don't look for updates
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
  );
  const pending = new Map();
  const errors = [];
  let seq = 0;
  let buf = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const e = msg.params.exceptionDetails;
        errors.push(e.exception?.description || e.text);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
      }
    }
  });
  const cdp = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject, method });
      chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + '\0');
    });
  const targets = async (match) => (await cdp('Target.getTargets')).targetInfos.filter((t) => t.url.includes(match));

  async function attach(targetId) {
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Runtime.enable', {}, sessionId);
    const run = async (expression, userGesture = true) => {
      const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    return { targetId, sessionId, run };
  }

  async function open(url) {
    const { targetId } = await cdp('Target.createTarget', { url });
    const page = await attach(targetId);
    await until(() => page.run(`location.href !== 'about:blank' && document.readyState === 'complete'`).catch(() => false), url);
    await cdp('Target.activateTarget', { targetId });
    return page;
  }

  let extension = EXT;
  if (allSites) {
    extension = path.join(work, 'extension');
    for (const name of ['background.js', 'content', 'icons', 'lib', 'offscreen', 'options', 'popup', 'result']) {
      fs.cpSync(path.join(EXT, name), path.join(extension, name), { recursive: true });
    }
    const { optional_host_permissions, ...manifest } = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
    fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({ ...manifest, host_permissions: optional_host_permissions }));
  }
  const { id: extId } = await cdp('Extensions.loadUnpacked', { path: extension });

  async function worker() {
    const [t] = await until(async () => { const l = await targets(`${extId}/background.js`); return l.length && l; }, 'the service worker');
    return attach(t.targetId);
  }

  // Click the toolbar icon on a page. This grants activeTab, as a real click does.
  async function openPopup(page) {
    const tab = (await cdp('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos;
    const url = await page.run('location.href');
    await cdp('Extensions.triggerAction', { id: extId, targetId: tab.find((t) => t.url === url).targetId });
    const [t] = await until(async () => { const l = await targets('popup/popup.html'); return l.length && l; }, 'the popup');
    const popup = await attach(t.targetId);
    await until(() => popup.run(`document.readyState === 'complete' && !!document.getElementById('capture')`), 'the popup to load');
    return popup;
  }

  // Drag with the mouse, in the page's CSS pixels. One point is a click.
  async function drag(page, from, to = from) {
    const mouse = (type, [x, y], buttons) =>
      cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 }, page.sessionId);
    await mouse('mousePressed', from, 1);
    if (to !== from) for (const f of [0.3, 0.7, 1]) await mouse('mouseMoved', from.map((v, i) => v + (to[i] - v) * f), 1);
    await mouse('mouseReleased', to, 0);
  }

  const popupClosed = () => until(async () => !(await targets('popup/popup.html')).length, 'the popup to close');

  async function waitForPreview(timeout = 60_000) {
    const [t] = await until(async () => { const l = await targets('result/result.html'); return l.length && l; }, 'the preview', timeout);
    const preview = await attach(t.targetId);
    await until(() => preview.run(`document.getElementById('status')?.textContent.startsWith('Ready')`), 'stitching');
    return preview;
  }

  async function close() {
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await gone;
    await sleep(300);
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  return { worker, drag, popupClosed, downloads, cdp, open, attach, targets, openPopup, waitForPreview, errors, extId, work, close };
}
