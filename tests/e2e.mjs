// End-to-end tests: node tests/e2e.mjs [scenario ...]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launch, serve, sleep, until } from './harness.mjs';

const OUT = process.env.FPS_OUT; // optional folder for the exported PDFs and a popup picture

// Every 20px band has its own colour on the left edge, so each row of the result can be checked.
const page = (title, height, extra = '', bodyStyle = '') => `<!doctype html><title>${title}</title>
<style>body{margin:0;${bodyStyle}} #bands{position:absolute;left:0;top:0;width:40px;height:${height}px}</style>
<div style="height:${height}px;position:relative"><canvas id="bands"></canvas>${extra}</div>
<script>{const c=document.getElementById('bands');c.width=1;c.height=${height}/20;const x=c.getContext('2d');c.style.imageRendering='pixelated';
for(let i=0;i<c.height;i++){x.fillStyle='rgb('+(i%2?200:60)+','+(i%250)+','+Math.floor(i/250)*40+')';x.fillRect(0,i,1,1)}}</script>`;

const PAGES = {
  '/floating': page('Floating', 4000, `
    <div style="position:absolute;inset:0"><div id="sticky" style="position:sticky;top:0;margin-left:100px;width:60px;height:30px;background:rgb(255,0,255)"></div></div>
    <div style="position:absolute;top:2000px;left:200px;height:1500px"><div style="position:sticky;top:0;width:60px;height:30px;background:rgb(0,255,255)"></div></div>
    <div id="fab" style="position:fixed;top:300px;left:300px;width:60px;height:30px;background:rgb(255,128,0)"></div>
    <div id="late" style="position:fixed;top:0;left:400px;width:60px;height:30px;background:rgb(0,255,0);display:none"></div>
    <script>addEventListener('scroll',()=>{document.getElementById('late').style.display=scrollY>400?'block':'none'})</script>`),
  '/lazy': page('Lazy', 34000, `<img loading="lazy" src="/slow.svg" width="60" height="60" style="position:absolute;left:100px;top:33000px">`),
  '/app': `<!doctype html><title>App</title><style>html,body{margin:0;height:100%;overflow:hidden}</style>
    <div style="position:fixed;inset:0;display:flex"><nav style="width:150px;background:rgb(255,0,255)"></nav>
    <main id="m" style="flex:1;overflow:auto;background:#fff">${page('App', 3000).replace(/<!doctype.*?<\/style>/s, '<style>#bands{position:absolute;left:0;top:0;width:40px;height:3000px}</style>')}</main></div>`,
  '/text': `<!doctype html><title>Text</title><style>body{margin:20px;font:18px/1.5 Arial}</style>${Array.from({ length: 220 }, (_, i) => `<p style="margin:0">Line ${i + 1} gypq the quick brown fox jumps over the lazy dog</p>`).join('')}`,
};

PAGES['/words'] = `<!doctype html><title>Words: a/b</title><style>body{margin:0;font:20px/30px Arial;height:2000px;position:relative} div{position:absolute;white-space:nowrap}</style>
  <div style="left:50px;top:40px">Alpha secret omega</div>
  <div style="left:50px;top:100px;width:80px;white-space:normal;word-break:break-all">日本語のテキストは折り返す</div>
  <div style="left:50px;top:300px;text-transform:uppercase">shouted</div>
  <div style="left:50px;top:340px;opacity:0">invisible</div>
  <div style="left:50px;top:380px;width:1px;height:1px;overflow:hidden">readeronly</div>
  <div style="left:50px;top:420px">Ünïcode Привет 😀</div>
  <div style="left:50px;top:1900px">Bottom</div>
  <div id="host" style="left:50px;top:460px"></div>
  <div style="position:fixed;left:400px;top:10px">Fixedbar</div>
  <script>host.attachShadow({mode:'open'}).innerHTML='<b>Shadowed</b>'</script>`;
PAGES['/menu'] = `<!doctype html><title>Menu</title><style>body{margin:0;height:3000px;background:rgb(10,20,30)}</style>
  <div style="position:fixed;left:0;top:0;width:100px;height:50px;background:rgb(255,0,0)"></div>
  <script>setTimeout(()=>{document.body.style.background='rgb(0,200,0)'},1500)</script>`;

const site = await serve((req, res) => {
  if (req.url === '/slow.svg') {
    setTimeout(() => {
      res.setHeader('content-type', 'image/svg+xml');
      res.end('<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60"><rect width="60" height="60" fill="rgb(255,0,0)"/></svg>');
    }, 700);
    return;
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(PAGES[req.url] || '');
});

async function capture(b, url) {
  const tab = await b.open(site.url + url);
  const popup = await b.openPopup(tab);
  popup.run(`document.getElementById('capture').click()`).catch(() => {});
  return { tab, preview: await b.waitForPreview() };
}

// Read the stitched image: gaps, wrong bands, and the vertical runs of a colour at a CSS x position.
const inspect = (preview, probes, height, bandX = 20) => preview.run(`(() => {
  const cs = [...document.querySelectorAll('#preview canvas')];
  const scale = devicePixelRatio; // the preview tab has the same one as the page
  const col = (x) => { const out = []; for (const c of cs) { const d = c.getContext('2d').getImageData(Math.round(x * scale), 0, 1, c.height).data; for (let i = 0; i < d.length; i += 4) out.push([d[i], d[i+1], d[i+2], d[i+3]]); } return out; };
  const near = (p, q) => Math.abs(p[0]-q[0]) < 6 && Math.abs(p[1]-q[1]) < 6 && Math.abs(p[2]-q[2]) < 6;
  const bands = col(${bandX});
  let gaps = col((cs[0].width - 1) / scale).filter((p) => p[3] !== 255).length, wrong = 0;
  bands.forEach((p, y) => {
    if (p[3] !== 255) gaps++;
    const css = y / scale, i = Math.floor(css / 20), edge = css % 20;
    if (css >= ${height} || edge < 2 || edge > 18) return;
    if (Math.abs(p[0] - (i % 2 ? 200 : 60)) > 1 || Math.abs(p[1] - i % 250) > 1 || Math.abs(p[2] - Math.floor(i / 250) * 40) > 1) wrong++;
  });
  const runs = {};
  for (const [name, x, rgb] of ${JSON.stringify(probes)}) {
    runs[name] = []; let start = -1;
    const c = col(x); c.push([-99, -99, -99]);
    c.forEach((p, y) => { const hit = near(p, rgb); if (hit && start < 0) start = y; if (!hit && start >= 0) { runs[name].push([Math.round(start / scale), Math.round((y - start) / scale)]); start = -1; } });
  }
  return { scale, height: Math.round(bands.length / scale), gaps, wrong, runs };
})()`);

// Keep exported files in the page instead of the Downloads folder.
async function exportPdf(preview, layout) {
  return preview.run(`(async () => {
    document.getElementById('pdf-layout').value = '${layout}';
    let blob; const real = chrome.downloads.download;
    chrome.downloads.download = async ({ url }) => { blob = await (await fetch(url)).blob(); };
    document.getElementById('dl-pdf').click();
    while (!document.getElementById('status').textContent.startsWith('Saved PDF')) await new Promise(r => setTimeout(r, 50));
    chrome.downloads.download = real;
    const b = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x);
    return btoa(s);
  })()`);
}

const FLOATING = [['sticky', 130, [255, 0, 255]], ['section', 230, [0, 255, 255]], ['fab', 330, [255, 128, 0]], ['late', 430, [0, 255, 0]]];

const scenarios = {};
for (const scale of [1, 1.25, 1.5]) {
  scenarios[`floating@${scale}`] = [{ scale }, async (b) => {
    const { tab, preview } = await capture(b, '/floating');
    const r = await inspect(preview, FLOATING, 4000);
    assert.equal(r.scale, scale);
    assert.equal(r.height, 4000);
    assert.equal(r.gaps, 0, 'blank rows');
    assert.equal(r.wrong, 0, 'misplaced rows');
    assert.deepEqual(r.runs, { sticky: [[0, 30]], section: [[2000, 30]], fab: [[300, 30]], late: [] });
    // the page is put back as it was
    assert.deepEqual(await tab.run(`[getComputedStyle(sticky).position, getComputedStyle(fab).opacity, sticky.style.position, late.style.opacity, !!document.getElementById('__fps-style')]`), ['sticky', '1', 'sticky', '', false]);
  }];
}

scenarios.lazy = [{ height: 850 }, async (b) => {
  const { preview } = await capture(b, '/lazy');
  const r = await inspect(preview, [['img', 130, [255, 0, 0]]], 34000);
  assert.equal(r.height, 34000);
  assert.equal(r.gaps + r.wrong, 0);
  assert.deepEqual(r.runs.img, [[33000, 60]]);
  // too tall for one image: copying must explain that, not fail silently
  await preview.run(`document.getElementById('copy').click()`);
  await until(() => preview.run(`document.getElementById('status').textContent.includes('too tall')`), 'the copy message');
  b.errors.length = 0; // that message is also logged
}];

scenarios.app = [{}, async (b) => {
  const { tab, preview } = await capture(b, '/app');
  const r = await inspect(preview, [['sidebar', 20, [255, 0, 255]]], 3000);
  assert.equal(r.height, 3000);
  assert.equal(r.gaps + r.wrong, 0);
  assert.deepEqual(r.runs.sidebar, []);
  assert.equal(await tab.run(`m.scrollTop`), 0);
}];

scenarios.cancel = [{}, async (b) => {
  const tab = await b.open(site.url + '/lazy');
  for (const phase of ['Loading', 'Capturing 2']) {
    const popup = await b.openPopup(tab);
    popup.run(`document.getElementById('capture').click()`).catch(() => {});
    await until(() => popup.run(`document.getElementById('progress-text').textContent.startsWith('${phase}')`), phase);
    await popup.run(`document.getElementById('cancel').click()`);
    const t = Date.now();
    await until(() => popup.run(`!document.getElementById('capture').disabled`), 'the capture to stop');
    assert.ok(Date.now() - t < 3000, 'cancel is quick');
    assert.equal(await popup.run(`document.getElementById('error').hidden`), true);
    assert.deepEqual(await tab.run(`[scrollY, !!document.getElementById('__fps-style')]`), [0, false]);
    await popup.run(`window.close()`).catch(() => {});
    await until(async () => !(await b.targets('popup/popup.html')).length, 'the popup to close');
  }
  await sleep(500);
  assert.equal((await b.targets('result/result.html')).length, 0, 'no preview after cancelling');
}];

scenarios.exports = [{ scale: 1.25 }, async (b) => {
  const { tab, preview } = await capture(b, '/text');
  // Rows where an A4 page ends must not cut through text.
  for (const layout of ['a4', 'letter', 'single']) {
    const pdf = Buffer.from(await exportPdf(preview, layout), 'base64');
    const text = pdf.toString('latin1');
    const heights = [...text.matchAll(/\/Width (\d+) \/Height (\d+)/g)].map((m) => +m[2]);
    const total = await preview.run(`[...document.querySelectorAll('#preview canvas')].reduce((n, c) => n + c.height, 0)`);
    assert.equal(heights.reduce((a, h) => a + h, 0), total, 'no rows lost or repeated');
    if (layout === 'single') assert.equal(heights.length, 1);
    else assert.ok(heights.length > 2);
    let y = 0;
    for (const h of heights.slice(0, -1)) {
      y += h;
      const dark = await preview.run(`(() => { const c = document.querySelector('#preview canvas'); const d = c.getContext('2d').getImageData(0, ${y} - 1, c.width, 2).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 200) n++; return n; })()`);
      assert.equal(dark, 0, `${layout}: text cut at row ${y}`);
    }
    if (OUT) fs.writeFileSync(path.join(OUT, `${layout}.pdf`), pdf);
  }

  // Copy: read the clipboard back.
  await b.cdp('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'], origin: `chrome-extension://${b.extId}` });
  await b.cdp('Target.activateTarget', { targetId: preview.targetId });
  await preview.run(`document.getElementById('copy').click()`);
  await until(() => preview.run(`document.getElementById('status').textContent.startsWith('Copied')`), 'copying');
  const same = await preview.run(`(async () => { const [item] = await navigator.clipboard.read(); const bmp = await createImageBitmap(await item.getType('image/png')); const c = document.querySelector('#preview canvas'); return bmp.width === c.width && bmp.height === c.height; })()`);
  assert.ok(same, 'the clipboard holds the whole image');

  // Recent captures: listed, can be opened, can be deleted.
  await b.cdp('Target.closeTarget', { targetId: preview.targetId });
  await b.cdp('Target.activateTarget', { targetId: tab.targetId });
  let popup = await b.openPopup(tab);
  await until(() => popup.run(`document.querySelectorAll('#recent-list li').length === 1`), 'the recent list');
  if (OUT) {
    const { data } = await b.cdp('Page.captureScreenshot', { format: 'png' }, popup.sessionId);
    fs.writeFileSync(path.join(OUT, 'popup.png'), Buffer.from(data, 'base64'));
  }
  popup.run(`document.querySelector('#recent-list .open').click()`).catch(() => {});
  const again = await b.waitForPreview();
  assert.equal(await again.run(`document.getElementById('title').textContent`), 'Text');
  await b.cdp('Target.activateTarget', { targetId: tab.targetId });
  await until(async () => !(await b.targets('popup/popup.html')).length, 'the popup to close');
  popup = await b.openPopup(tab);
  await until(() => popup.run(`document.querySelectorAll('#recent-list li').length === 1`), 'the recent list');
  await popup.run(`document.querySelector('#recent-list .delete').click()`);
  await until(() => popup.run(`document.getElementById('recent').hidden`), 'the list to empty');
}];

const size = (preview) => preview.run(`(() => { const c = document.querySelector('#preview canvas'); return [c.width, c.height]; })()`);
const pixel = (preview, x, y) => preview.run(`[...document.querySelector('#preview canvas').getContext('2d').getImageData(${x}, ${y}, 1, 1).data]`);
const setSettings = (p, s) => p.run(`chrome.storage.local.set(${JSON.stringify(s)})`);
const wordsOf = (preview) => preview.run(`(async () => { const { getCapture } = await import('/lib/db.js'); return (await getCapture(new URLSearchParams(location.search).get('id'))).words; })()`);

async function click(b, tab, id, delay) {
  const popup = await b.openPopup(tab);
  if (delay) await popup.run(`(() => { const d = document.getElementById('delay'); d.value = '${delay}'; d.dispatchEvent(new Event('change')); })()`);
  popup.run(`document.getElementById('${id}').click()`).catch(() => {});
}

scenarios.visible = [{ scale: 1.25 }, async (b) => {
  const tab = await b.open(site.url + '/menu');
  const [w, h] = await tab.run(`(scrollTo(0, 500), [document.documentElement.clientWidth, innerHeight])`);
  const start = Date.now();
  await click(b, tab, 'capture-visible', 3);
  await b.popupClosed(); // so that a menu on the page can be opened
  const preview = await b.waitForPreview();
  assert.ok(Date.now() - start >= 3000, 'waits');
  assert.deepEqual(await size(preview), [Math.round(w * 1.25), Math.round(h * 1.25)]);
  assert.deepEqual(await pixel(preview, 300, 300), [0, 200, 0, 255], 'captured after the delay');
  assert.deepEqual(await pixel(preview, 20, 20), [255, 0, 0, 255], 'fixed parts are kept');
  assert.equal(await tab.run('scrollY'), 500);
}];

scenarios.area = [{ scale: 1.5 }, async (b) => {
  const tab = await b.open(site.url + '/floating');
  await tab.run('scrollTo(0, 1000)');
  // Esc cancels
  await click(b, tab, 'capture-area');
  await b.popupClosed();
  const overlay = `[...document.documentElement.children].some((e) => e.style.zIndex === '2147483647')`;
  await until(() => tab.run(overlay), 'the overlay');
  await b.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, tab.sessionId);
  await until(() => tab.run(`!(${overlay})`), 'the overlay to close');
  // a plain click does nothing, a drag captures
  await click(b, tab, 'capture-area');
  await b.popupClosed();
  await until(() => tab.run(overlay), 'the overlay');
  await b.drag(tab, [200, 200]);
  assert.ok(await tab.run(overlay));
  await b.drag(tab, [500, 400], [20, 100]); // backwards
  const preview = await b.waitForPreview();
  assert.deepEqual(await size(preview), [720, 450]);
  // y 100 on screen is y 1100 on the page: band 55, and the overlay is gone
  assert.deepEqual(await pixel(preview, 5, 15), [200, 55, 0, 255]);
  assert.deepEqual(await pixel(preview, 600, 5), [255, 255, 255, 255]);
  assert.equal(await tab.run(overlay), false);
}];

scenarios.instant = [{}, async (b) => {
  const tab = await b.open(site.url + '/words');
  for (const [format, magic] of [['png', '\x89PNG'], ['jpg', '\xff\xd8\xff'], ['pdf', '%PDF']]) {
    const popup = await b.openPopup(tab);
    await setSettings(popup, { afterCapture: format, filenamePattern: '{site} - {title}' });
    popup.run(`document.getElementById('capture').click()`).catch(() => {});
    const file = path.join(b.downloads, `127.0.0.1 - Words a b.${format}`);
    await until(() => fs.existsSync(file), file);
    assert.ok(fs.readFileSync(file).toString('latin1').startsWith(magic), format);
    await b.popupClosed();
    await until(async () => !(await b.targets('offscreen/')).length, 'the hidden page to close');
  }
  assert.equal((await b.targets('result/result.html')).length, 0, 'no preview');
}];

scenarios.words = [{ scale: 1.25 }, async (b) => {
  const { preview } = await capture(b, '/words');
  const words = await wordsOf(preview);
  const texts = words.map((w) => w[0]);
  for (const t of ['Alpha', 'secret', 'omega', 'SHOUTED', 'Ünïcode', 'Привет', '😀', 'Shadowed', 'Bottom', 'Fixedbar']) {
    assert.equal(texts.filter((x) => x === t).length, 1, t);
  }
  assert.ok(!texts.some((t) => /invisible|readeronly/i.test(t)));
  const cjk = words.filter((w) => /[\u3000-\u9fff]/.test(w[0]));
  assert.equal(cjk.map((w) => w[0]).join(''), '日本語のテキストは折り返す');
  assert.ok(cjk.length > 2, 'one piece per line');
  const alpha = words.find((w) => w[0] === 'Alpha');
  assert.ok(Math.abs(alpha[1] - 50) < 1 && Math.abs(alpha[2] + alpha[4] / 2 - 55) < 2, 'in place');
  await preview.run(`document.getElementById('page-details').click()`);
  const pdf = Buffer.from(await exportPdf(preview, 'a4'), 'base64');
  if (OUT) fs.writeFileSync(path.join(OUT, 'words.pdf'), pdf);
}];

scenarios.editor = [{ width: 1100, height: 900 }, async (b) => {
  const { preview } = await capture(b, '/words');
  await b.cdp('Target.activateTarget', { targetId: preview.targetId });
  // Wide enough to show the picture at its full size.
  await b.cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }, preview.sessionId);
  await sleep(300);
  const tool = (t) => preview.run(`document.querySelector('[data-tool=${t}]').click()`);
  // Position on screen of a point of the current picture.
  const at = async (x, y) => { const [l, t] = await preview.run(`(() => { const r = document.getElementById('stage').getBoundingClientRect(); return [r.left, r.top]; })()`); return [l + x, t + y]; };
  const stageSize = () => preview.run(`(() => { const r = document.getElementById('stage').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
  // Pixels of the exported PNG.
  const exported = (points) => preview.run(`(async () => {
    let blob; const real = chrome.downloads.download;
    chrome.downloads.download = async ({ url }) => { blob = await (await fetch(url)).blob(); };
    document.getElementById('dl-png').click();
    while (!blob) await new Promise((r) => setTimeout(r, 30));
    chrome.downloads.download = real;
    const bmp = await createImageBitmap(blob); const c = new OffscreenCanvas(bmp.width, bmp.height); const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
    while (document.getElementById('dl-png').disabled) await new Promise((r) => setTimeout(r, 30));
    return { size: [bmp.width, bmp.height], px: ${JSON.stringify(points)}.map(([a, b]) => [...x.getImageData(a, b, 1, 1).data].slice(0, 3)) };
  })()`);

  const before = await stageSize();
  await tool('cover');
  await b.drag(preview, await at(300, 100), await at(400, 150));
  await tool('box');
  await b.drag(preview, await at(300, 200), await at(400, 250));
  await tool('arrow');
  await b.drag(preview, await at(300, 300), await at(500, 300));
  const secret = (await wordsOf(preview)).find((w) => w[0] === 'secret');
  await tool('blur');
  await b.drag(preview, await at(secret[1] - 4, 38), await at(secret[1] + secret[3] + 1, 74));
  await tool('text');
  await b.drag(preview, await at(300, 400));
  await b.cdp('Input.insertText', { text: 'Note' }, preview.sessionId);
  let out = await exported([[350, 120], [300, 225], [350, 225], [350, 300]]);
  assert.deepEqual(out.px, [[0, 0, 0], [229, 57, 53], [255, 255, 255], [229, 57, 53]]);

  // The blur shows grey where the word was, and nothing sharp or dark enough to read.
  const row = await exported(Array.from({ length: 50 }, (_, i) => [Math.round(secret[1]) + i, 57]));
  const greys = row.px.map((p) => p[0]);
  assert.ok(Math.min(...greys) > 120 && Math.max(...greys) < 253, `blurred: ${greys}`);
  assert.ok(greys.every((g, i) => !i || Math.abs(g - greys[i - 1]) < 12), `smooth: ${greys}`);

  if (OUT) {
    await tool('blur');
    const { data } = await b.cdp('Page.captureScreenshot', { format: 'png' }, preview.sessionId);
    fs.writeFileSync(path.join(OUT, 'editor.png'), Buffer.from(data, 'base64'));
    await tool('blur');
  }

  // Crop, then check that shapes keep their place in the picture and hidden text is not in the PDF.
  await tool('crop');
  await b.drag(preview, await at(40, 30), await at(540, 480));
  assert.deepEqual(await stageSize(), [500, 450]);
  out = await exported([[310, 90], [260, 195]]);
  assert.deepEqual(out, { size: [500, 450], px: [[0, 0, 0], [229, 57, 53]] });
  const pdf = Buffer.from(await exportPdf(preview, 'a4'), 'base64');
  const { inflateSync } = await import('node:zlib');
  const raw = pdf.toString('latin1');
  const streams = [...raw.matchAll(/FlateDecode \/Length (\d+) >>\nstream\n/g)].map((m) => inflateSync(pdf.subarray(m.index + m[0].length, m.index + m[0].length + +m[1])).toString('latin1'));
  const cmap = new Map([...streams.find((s) => s.includes('beginbfchar')).matchAll(/^<(....)> <(.+)>$/gm)].map((m) => [m[1], Buffer.from(m[2], 'hex').swap16().toString('utf16le')]));
  const text = [...streams[0].matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => m[1].match(/..../g).map((c) => cmap.get(c)).join('')).join('');
  assert.match(text, /Alpha omega/);
  assert.doesNotMatch(text, /secret|Bottom|Fixedbar/);
  if (OUT) fs.writeFileSync(path.join(OUT, 'edited.pdf'), pdf);

  // A crop inside the crop, then undo, redo and reset
  await tool('crop');
  await b.drag(preview, await at(100, 100), await at(200, 150));
  assert.deepEqual(await stageSize(), [100, 50]);
  const key = (k, modifiers) => b.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0), modifiers }, preview.sessionId);
  await key('z', 2);
  assert.deepEqual(await stageSize(), [500, 450]);
  await key('y', 2);
  assert.deepEqual(await stageSize(), [100, 50]);
  await preview.run(`document.getElementById('reset').click()`);
  assert.deepEqual(await stageSize(), before);
  out = await exported([[350, 120]]);
  assert.deepEqual(out, { size: before, px: [[255, 255, 255]] });

  // Page details make the image taller, without covering it
  await preview.run(`document.getElementById('page-details').click()`);
  out = await exported([[5, 5]]);
  assert.equal(out.size[0], before[0]);
  assert.ok(out.size[1] > before[1] + 40);
}];

scenarios.settings = [{}, async (b) => {
  const page = await b.open(`chrome-extension://${b.extId}/options/options.html`);
  await until(() => page.run(`document.getElementById('example').textContent.startsWith('Example page 2')`), 'the settings');
  const set = (id, prop, value) => page.run(`(() => { const e = document.getElementById('${id}'); e.${prop} = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input')); })()`);
  await set('filenamePattern', 'value', '../{site}: {title}?');
  assert.equal(await page.run(`document.getElementById('example').textContent`), 'example.com Example page.png');
  await set('selectableText', 'checked', false);
  await set('afterCapture', 'value', 'pdf');
  const read = () => page.run(`import('/lib/settings.js').then((m) => m.getSettings())`);
  await until(async () => (await read()).afterCapture === 'pdf', 'saving');
  assert.equal((await read()).selectableText, false);
  if (OUT) {
    const { data } = await b.cdp('Page.captureScreenshot', { format: 'png' }, page.sessionId);
    fs.writeFileSync(path.join(OUT, 'settings.png'), Buffer.from(data, 'base64'));
  }
  await set('filenamePattern', 'value', ' ');
  await until(async () => (await read()).filenamePattern === '{title} {date} {time}', 'the default name');
  await page.run(`document.getElementById('reset').click()`);
  await until(async () => (await read()).afterCapture === 'preview', 'the reset');
}];

const wanted = process.argv.slice(2);
const list = Object.entries(scenarios).filter(([name]) => !wanted.length || wanted.some((w) => name.startsWith(w)));
let failed = 0;
const queue = [...list];
// Each scenario has its own Chrome; run three at a time.
await Promise.all(Array.from({ length: 3 }, async () => {
  for (let next; (next = queue.shift()); ) {
    const [name, [options, test]] = next;
    const start = Date.now();
    const b = await launch(options);
    try {
      await test(b);
      assert.deepEqual(b.errors, [], 'errors logged by the extension');
      console.log(`ok    ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}: ${e.stack}\n${b.errors.join('\n')}`);
    } finally {
      await b.close();
    }
  }
}));
site.close();
console.log(failed ? `${failed} failed` : `All ${list.length} passed`);
process.exit(failed ? 1 : 0);
