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
  res.end(PAGES[req.url.replace(/\?long=.*/, '')] || '');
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

// ---------- added in 1.3.0 ----------

PAGES['/article'] = `<!doctype html><title>Article</title><style>body{margin:0;font:16px/24px Arial;width:880px} p,h2{margin:0 0 16px;padding:0 20px} .pic{display:block;margin:0 20px 16px}</style>
  ${Array.from({ length: 14 }, (_, i) => `<h2>Heading ${i}</h2><p>${`Words of paragraph ${i} go on for a while. `.repeat(14)}</p>
  <svg class="pic" width="400" height="${150 + (i % 4) * 70}"><rect width="400" height="500" fill="rgb(90,140,${i * 10})"/></svg>`).join('')}
  <p><a id="plain" href="/target(1)?q=a b">Plain link</a> <a id="mail" href="mailto:a@example.com">Mail</a> <a href="javascript:void 0">Script</a> <a id="gone" href="/hidden" style="opacity:0">Hidden</a></p>
  <a id="picture" href="https://example.com/é"><img src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='120' height='80'/>" width="120" height="80"></a>`;
PAGES['/element'] = page('Element', 5000, `
  <div style="position:fixed;top:0;left:0;right:0;height:50px;background:rgb(255,0,255)"></div>
  <div id="tall" style="position:absolute;left:100px;top:900px;width:300px;height:1800px;background:rgb(0,0,255)"><div style="height:20px;background:rgb(255,0,0)"></div><div style="position:absolute;bottom:0;height:20px;width:100%;background:rgb(0,255,0)"></div></div>
  <div id="last" style="position:absolute;left:100px;top:4900px;width:200px;height:100px;background:rgb(0,255,255)"><b id="inner" style="position:absolute;left:50px;top:30px;width:40px;height:20px;background:rgb(1,2,3)"></b></div>
  <div id="list" style="position:absolute;left:500px;top:100px;width:200px;height:300px;overflow:auto"><div style="height:1000px;background:rgb(9,9,200)"></div><div style="height:50px;background:rgb(200,9,9)"></div></div>`);
PAGES['/banner'] = page('Banner', 2000, `<div id="banner" style="position:fixed;left:100px;top:100px;width:300px;height:100px;background:rgb(255,0,0)"><span id="word">Cookies</span></div>
  <div id="ad" style="position:absolute;left:100px;top:300px;width:300px;height:100px;background:rgb(0,255,0);display:flex!important"></div>`);

const { inflateSync } = await import('node:zlib');
function readPdf(pdf) {
  const raw = pdf.toString('latin1');
  return [...raw.matchAll(/\/Type \/Page \/Parent.*?\/Contents/gs)].map(([page], i) => {
    const heights = [...raw.matchAll(/\/Width (\d+) \/Height (\d+)/g)].map((m) => [+m[1], +m[2]]);
    const [w, h] = page.match(/MediaBox \[0 0 ([\d.]+) ([\d.]+)/).slice(1).map(Number);
    const links = [...page.matchAll(/\/Rect \[([^\]]+)\].*?\/URI \((.*?)\) >> >>/g)].map((m) => ({ rect: m[1].split(' ').map(Number), url: m[2].replace(/\\(.)/g, '$1') }));
    return { w, h, imgW: heights[i][0], imgH: heights[i][1], links };
  });
}

const overlayOn = `[...document.documentElement.children].some((e) => e.style.zIndex === '2147483647')`;
async function startPicker(b, tab, id) {
  await click(b, tab, id);
  await b.popupClosed();
  await until(() => tab.run(overlayOn), 'the overlay');
}
const move = (b, page, x, y) => b.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, page.sessionId);
const press = (b, page, key, code) => b.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code }, page.sessionId);
const closeTab = (b, t) => b.cdp('Target.closeTarget', { targetId: t.targetId });

scenarios.pdf = [{ scale: 1.25, width: 900 }, async (b) => {
  const { tab, preview } = await capture(b, '/article');
  const boxes = await tab.run(`[...document.querySelectorAll('h2, p, svg')].map((e) => { const r = e.getBoundingClientRect(); return [e.localName, r.top + scrollY, r.bottom + scrollY]; })`);
  for (const layout of ['a4', 'letter']) {
    const pdf = Buffer.from(await exportPdf(preview, layout), 'base64');
    if (OUT) fs.writeFileSync(path.join(OUT, `article-${layout}.pdf`), pdf);
    const pages = readPdf(pdf);
    assert.ok(pages.length > 3);
    let y = 0;
    for (const p of pages.slice(0, -1)) {
      y += p.imgH / 1.25;
      const cut = boxes.filter(([, top, bottom]) => y > top + 1 && y < bottom - 1);
      assert.deepEqual(cut, [], `${layout}: page ends inside an element at ${y}`);
      const before = boxes.filter(([, , bottom]) => bottom <= y + 1).at(-1);
      assert.notEqual(before[0], 'h2', 'a heading is not left alone at the end of a page');
    }
    // Links: the right addresses, in the right places
    const top0 = pages.slice(0, -1).reduce((n, p) => n + p.imgH / 1.25, 0);
    const links = pages.flatMap((p) => p.links);
    assert.deepEqual(links.map((l) => l.url).sort(), [`${site.url}/target(1)?q=a%20b`, 'https://example.com/%C3%A9', 'mailto:a@example.com'].sort());
    const last = pages.at(-1);
    const k = last.w / (last.imgW / 1.25);
    // A picture's link also covers the rest of its line, a few points more.
    for (const [id, url, slack] of [['plain', '/target', 1.5], ['picture', 'example.com/%', 4]]) {
      const [l, t, r, bt] = await tab.run(`(() => { const r = document.querySelector('#${id}').getBoundingClientRect(), i = document.querySelector('#${id} img')?.getBoundingClientRect() || r; return [i.left, i.top + scrollY, i.right, i.bottom + scrollY]; })()`);
      const { rect } = last.links.find((x) => x.url.includes(url));
      const want = [l * k, last.h - (bt - top0) * k, r * k, last.h - (t - top0) * k];
      rect.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < slack, `${id}: ${rect} / ${want}`));
    }
  }
}];

scenarios.element = [{ scale: 1.25 }, async (b) => {
  const tab = await b.open(site.url + '/element');
  const S = 1.25;
  // Taller than the screen, with a fixed header over the page. Scrolls back afterwards.
  await tab.run('scrollTo(0, 1200)');
  await startPicker(b, tab, 'capture-element');
  await move(b, tab, 200, 300);
  await b.drag(tab, [200, 300]);
  let preview = await b.waitForPreview();
  assert.deepEqual(await size(preview), [300 * S, 1800 * S]);
  let r = await inspect(preview, [['top', 100, [255, 0, 0]], ['end', 100, [0, 255, 0]], ['header', 100, [255, 0, 255]], ['body', 100, [0, 0, 255]]], 0, 100);
  assert.deepEqual(r.runs, { top: [[0, 20]], end: [[1780, 20]], header: [], body: [[20, 1760]] });
  assert.equal(await tab.run('scrollY'), 1200);
  await closeTab(b, preview);

  // At the very end of the page, chosen by going up from a part inside it
  await b.cdp('Target.activateTarget', { targetId: tab.targetId });
  await tab.run('scrollTo(0, 9999)');
  const at = await tab.run(`(() => { const r = inner.getBoundingClientRect(); return [r.left + 5, r.top + 5]; })()`);
  await startPicker(b, tab, 'capture-element');
  await move(b, tab, ...at);
  await press(b, tab, 'ArrowUp', 38);
  await b.drag(tab, at);
  preview = await b.waitForPreview();
  assert.deepEqual(await size(preview), [200 * S, 100 * S]);
  assert.deepEqual(await pixel(preview, 10, 10), [0, 255, 255, 255]);
  assert.deepEqual(await pixel(preview, 60 * S, 40 * S), [1, 2, 3, 255]);
  await closeTab(b, preview);

  // A box that scrolls by itself: everything in it
  await b.cdp('Target.activateTarget', { targetId: tab.targetId });
  await tab.run('scrollTo(0, 0)');
  await startPicker(b, tab, 'capture-element');
  await move(b, tab, 600, 200);
  await press(b, tab, 'ArrowUp', 38);
  await b.drag(tab, [600, 200]);
  preview = await b.waitForPreview();
  r = await inspect(preview, [['blue', 50, [9, 9, 200]], ['red', 50, [200, 9, 9]]], 0, 50);
  assert.deepEqual(r.runs, { blue: [[0, 1000]], red: [[1000, 50]] });
  assert.equal(await tab.run('list.scrollTop'), 0);

  // An element in an app-style page
  await closeTab(b, preview);
  const app = await b.open(site.url + '/app');
  await app.run(`m.querySelector('div').insertAdjacentHTML('beforeend', '<div id="deep" style="position:absolute;left:100px;top:600px;width:100px;height:1500px;background:linear-gradient(rgb(255,0,0) 50%,rgb(0,255,0) 50%)"></div>'); m.scrollTop = 600`);
  await startPicker(b, app, 'capture-element');
  await move(b, app, 300, 200);
  await b.drag(app, [300, 200]);
  preview = await b.waitForPreview();
  assert.deepEqual(await size(preview), [100 * S, 1500 * S]);
  r = await inspect(preview, [['red', 50, [255, 0, 0]], ['green', 50, [0, 255, 0]]], 0, 50);
  assert.deepEqual(r.runs, { red: [[0, 750]], green: [[750, 750]] });
  assert.equal(await app.run('m.scrollTop'), 600);
}];

scenarios.hide = [{ width: 1000 }, async (b) => {
  const tab = await b.open(site.url + '/banner');
  const style = () => tab.run(`[banner.getAttribute('style'), ad.getAttribute('style')].join('|')`);
  const original = await style();
  // Esc puts everything back
  await startPicker(b, tab, 'capture-hide');
  await move(b, tab, 300, 180);
  await b.drag(tab, [300, 180]);
  assert.equal(await tab.run('getComputedStyle(banner).display'), 'none');
  await press(b, tab, 'Escape', 27);
  assert.equal(await tab.run('getComputedStyle(banner).display'), 'block');
  assert.equal(await tab.run(overlayOn), false);
  // Hide both, undo and repeat one, then capture with the button in the panel
  await startPicker(b, tab, 'capture-hide');
  for (const p of [[300, 180], [300, 350]]) { await move(b, tab, ...p); await b.drag(tab, p); }
  await b.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', windowsVirtualKeyCode: 90, modifiers: 2 }, tab.sessionId);
  assert.deepEqual(await tab.run(`[banner, ad].map((e) => getComputedStyle(e).display)`), ['none', 'flex']);
  await move(b, tab, 300, 350);
  await b.drag(tab, [300, 350]);
  assert.equal(await tab.run('getComputedStyle(ad).display'), 'none');
  await b.drag(tab, [300, 350]); // a second click hides nothing more
  await move(b, tab, 300, 351);
  if (OUT) await shot(b, tab, 'hide.png');
  // The panel is in a closed shadow root: find the button through the accessibility tree.
  const { nodes } = await b.cdp('Accessibility.getFullAXTree', {}, tab.sessionId);
  const button = nodes.find((n) => n.role?.value === 'button' && n.name?.value === 'Capture entire page');
  const { model } = await b.cdp('DOM.getBoxModel', { backendNodeId: button.backendDOMNodeId }, tab.sessionId);
  await b.drag(tab, [model.content[0] + 5, model.content[1] + 5]);
  const preview = await b.waitForPreview();
  const r = await inspect(preview, [['banner', 300, [255, 0, 0]], ['ad', 300, [0, 255, 0]]], 2000);
  assert.equal(r.height, 2000);
  assert.deepEqual(r.runs, { banner: [], ad: [] });
  assert.ok(!(await wordsOf(preview)).some((w) => w[0] === 'Cookies'), 'hidden text is not in the PDF');
  await until(async () => (await tab.run('getComputedStyle(banner).display')) === 'block', 'the page to be put back');
  const plain = (s) => s.replace(/\s|;(?=\||$)/g, '');
  assert.equal(plain(await style()), plain(original));
}];

const shot = async (b, p, name) => {
  const { data } = await b.cdp('Page.captureScreenshot', { format: 'png' }, p.sessionId);
  fs.writeFileSync(path.join(OUT, name), Buffer.from(data, 'base64'));
};

async function selectTabs(b) {
  for (const u of ['/floating', '/text']) await b.open(site.url + u);
  const tab = await b.open(site.url + '/words');
  const sw = await b.worker();
  const select = () => sw.run(`chrome.tabs.query({}).then(async (l) => { const mine = l.filter((t) => !t.url || t.url.startsWith('${site.url}') || t.url === 'about:blank'); const front = mine.find((t) => t.url?.endsWith('/words')); await chrome.tabs.highlight({ tabs: [front, ...mine.filter((t) => t !== front)].map((t) => t.index) }); return mine.length; })`);
  assert.equal(await select(), 4); // the blank tab can't be captured
  await setSettings(sw, { filenamePattern: '{title}' });
  const popup = await b.openPopup(tab);
  await until(() => popup.run(`!document.getElementById('tabs').hidden && document.getElementById('tab-count').textContent === '4'`), 'the tab buttons');
  return { sw, popup };
}

scenarios['tabs-together'] = [{ allSites: true }, async (b) => {
  const { sw, popup } = await selectTabs(b);
  if (OUT) await shot(b, popup, 'popup-tabs.png');
  popup.run(`document.getElementById('tabs-together').click()`).catch(() => {});
  const file = path.join(b.downloads, 'Floating and 2 more.pdf');
  await until(() => fs.existsSync(file), file, 60_000);
  const pages = readPdf(fs.readFileSync(file));
  assert.ok(pages.length > 8, `${pages.length} pages`);
  if (OUT) fs.copyFileSync(file, path.join(OUT, 'tabs.pdf'));
  // The same tabs are selected again, and the one that failed is reported.
  await until(async () => !(await sw.run(`chrome.action.getBadgeText({})`)).includes('…'), 'the end');
  assert.deepEqual(await sw.run(`chrome.tabs.query({ highlighted: true }).then((l) => [l.length, l.find((t) => t.active).url])`), [4, `${site.url}/words`]);
  assert.match((await sw.run(`chrome.storage.session.get('lastError')`)).lastError, /^1 of 4 tabs could not be captured/);
}];

scenarios['tabs-separate'] = [{ allSites: true }, async (b) => {
  const { popup } = await selectTabs(b);
  popup.run(`document.getElementById('tabs-separate').click()`).catch(() => {});
  await until(async () => (await b.targets('result/result.html')).length === 3, 'three previews', 60_000);
}];

scenarios.menu = [{ allSites: true }, async (b) => {
  const tab = await b.open(site.url + '/menu');
  const sw = await b.worker();
  // Chrome's menu can't be opened in a test, so check that the items exist and send the click by hand.
  const exists = (id) => sw.run(`new Promise((r) => chrome.contextMenus.update('${id}', {}, () => r(!chrome.runtime.lastError)))`);
  for (const id of ['full', 'visible', 'area', 'element', 'hide']) await until(() => exists(id), id);
  await setSettings(sw, { contextMenu: false });
  await until(async () => !(await exists('full')), 'the menu to go');
  await setSettings(sw, { contextMenu: true });
  await until(() => exists('hide'), 'the menu to return');
  await sw.run(`chrome.tabs.query({ active: true }).then(([t]) => chrome.contextMenus.onClicked.dispatch({ menuItemId: 'visible' }, t))`);
  const preview = await b.waitForPreview();
  assert.equal((await size(preview))[1], await tab.run('innerHeight'));
}];

scenarios.update = [{}, async (b) => {
  const tab = await b.open(site.url + '/words');
  const sw = await b.worker();
  const badge = () => sw.run('chrome.action.getBadgeText({})');
  const calls = () => sw.run('globalThis.calls.length');
  const again = () => setSettings(sw, { nextUpdateCheck: 0 });
  await sleep(500); // the check at installation, which can't reach GitHub here
  const answer = (tag) => sw.run(`globalThis.calls = []; globalThis.fetch = async (...a) => { calls.push(a); return new Response(JSON.stringify({ tag_name: '${tag}', html_url: 'https://evil.example' })); }; 1`);
  const own = (await sw.run('chrome.runtime.getManifest().version'));
  const visit = async (want) => {
    const popup = await b.openPopup(tab);
    await until(() => popup.run(`document.getElementById('update').hidden === ${!want} && document.getElementById('update-version').textContent === '${want}'`), `the notice "${want}"`);
    return popup;
  };
  const leave = async (popup) => { await popup.run('window.close()').catch(() => {}); await b.popupClosed(); };

  await answer(`v${own}`);
  await again();
  let popup = await visit('');
  await until(async () => (await calls()) === 1, 'the check');
  assert.equal(await badge(), '');
  await leave(popup);
  // Not twice in a day
  popup = await visit('');
  await sleep(300);
  assert.equal(await calls(), 1);
  await leave(popup);
  // A newer one: a number, not text, so 1.10 is newer than 1.9
  await answer('v1.10.0');
  await again();
  popup = await visit('1.10.0');
  await until(async () => (await badge()) === 'NEW', 'the badge');
  assert.deepEqual(await sw.run('[calls[0][0], calls[0][1].credentials]'), ['https://api.github.com/repos/404mahmud/full-page-screenshot/releases/latest', 'omit']);
  if (OUT) await shot(b, popup, 'popup-update.png');
  await popup.run(`document.getElementById('update-dismiss').click()`);
  await until(async () => (await badge()) === '', 'the badge to go');
  assert.equal(await popup.run(`document.getElementById('update').hidden`), true);
  await leave(popup);
  // Strange answers are ignored, and the setting turns it off
  await answer('<b>9.9.9</b>');
  await again();
  popup = await visit('');
  await until(async () => (await calls()) === 1, 'the check');
  await leave(popup);
  await setSettings(sw, { updateCheck: false });
  await answer('v9.0.0');
  await again();
  popup = await visit('');
  await sleep(300);
  assert.equal(await calls(), 0);
}];

scenarios.tools = [{ width: 1100, height: 900 }, async (b) => {
  const { preview } = await capture(b, '/words');
  await b.cdp('Target.activateTarget', { targetId: preview.targetId });
  await b.cdp('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false }, preview.sessionId);
  await sleep(300);
  const tool = (t) => preview.run(`document.querySelector('[data-tool=${t}]').click()`);
  const color = () => preview.run(`document.getElementById('color').value`);
  const at = async (x, y) => { const [l, t] = await preview.run(`(() => { const r = document.getElementById('stage').getBoundingClientRect(); return [r.left, r.top]; })()`); return [l + x, t + y]; };
  const exported = (points) => preview.run(`(async () => {
    let blob; const real = chrome.downloads.download;
    chrome.downloads.download = async ({ url }) => { blob = await (await fetch(url)).blob(); };
    document.getElementById('dl-png').click();
    while (!blob) await new Promise((r) => setTimeout(r, 30));
    chrome.downloads.download = real;
    const bmp = await createImageBitmap(blob); const c = new OffscreenCanvas(bmp.width, bmp.height); const x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
    while (document.getElementById('dl-png').disabled) await new Promise((r) => setTimeout(r, 30));
    return ${JSON.stringify(points)}.map(([a, b]) => [...x.getImageData(a, b, 1, 1).data].slice(0, 3));
  })()`);
  await tool('step');
  await b.drag(preview, await at(320, 100));
  await b.drag(preview, await at(320, 200));
  await tool('pen');
  await b.drag(preview, await at(320, 300), await at(520, 300));
  await b.drag(preview, await at(320, 350)); // a click draws nothing
  await tool('highlight');
  assert.equal(await color(), '#ffeb3b');
  await b.drag(preview, await at(320, 400), await at(520, 440));
  await tool('box');
  assert.equal(await color(), '#e53935');
  if (OUT) await shot(b, preview, 'tools.png');
  const red = [229, 57, 53];
  const px = await exported([[311, 100], [311, 200], [420, 300], [320, 350], [420, 420]]);
  assert.deepEqual(px.slice(0, 4), [red, red, red, [255, 255, 255]]);
  assert.ok(px[4][2] > 150 && px[4][2] < 200 && px[4][0] === 255, `see-through yellow: ${px[4]}`);
  // Numbers go on from the ones that are left
  await preview.run(`for (let i = 0; i < 3; i++) document.getElementById('undo').click()`);
  assert.deepEqual((await exported([[311, 100], [311, 200]])), [red, [255, 255, 255]]);
}];

scenarios.toolbar = [{}, async (b) => {
  const { preview } = await capture(b, `/words?long=${'abcDEF123'.repeat(80)}`);
  for (const width of [1920, 1400, 1000, 600]) {
    await b.cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }, preview.sessionId);
    await sleep(200);
    const r = await preview.run(`(() => {
      const box = (s) => document.querySelector(s).getBoundingClientRect();
      const i = box('.info'), m = box('#meta'), a = box('.actions');
      const e = document.getElementById('meta');
      return { clear: m.right <= a.left || m.bottom <= a.top, inside: m.right <= i.right + 1 && (getComputedStyle(e).overflow === 'hidden' || e.scrollWidth <= e.clientWidth), lines: m.height, page: document.documentElement.scrollWidth <= innerWidth, tip: e.title.includes('long=') };
    })()`);
    assert.ok(r.clear && r.inside && r.lines < 20 && r.page && r.tip, `${width}: ${JSON.stringify(r)}`);
    if (OUT && width === 1920) await shot(b, preview, 'toolbar.png');
  }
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
