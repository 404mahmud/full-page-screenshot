import { DEFAULTS, buildFilename, getSettings, setSettings } from '../lib/settings.js';

const $ = (id) => document.getElementById(id);
const FIELDS = ['afterCapture', 'jpgQuality', 'pdfLayout', 'filenamePattern', 'pageDetails', 'selectableText'];

function read(field) {
  const el = $(field);
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'range') return Number(el.value);
  return el.value;
}

function showExtras() {
  $('quality-value').textContent = $('jpgQuality').value;
  const pattern = $('filenamePattern').value.trim() || DEFAULTS.filenamePattern;
  const example = { title: 'Example page', url: 'https://www.example.com/', createdAt: Date.now() };
  $('example').textContent = `${buildFilename(pattern, example)}.png`;
}

async function show() {
  const settings = await getSettings();
  for (const field of FIELDS) {
    const el = $(field);
    if (el.type === 'checkbox') el.checked = settings[field];
    else el.value = settings[field];
  }
  showExtras();
}

for (const field of FIELDS) {
  $(field).addEventListener('input', async () => {
    showExtras();
    await setSettings({ [field]: read(field) }); // an empty file name falls back to the default
    $('saved').textContent = 'Saved.';
  });
}

$('reset').addEventListener('click', async () => {
  await setSettings(Object.fromEntries(FIELDS.map((f) => [f, DEFAULTS[f]])));
  await show();
  $('saved').textContent = 'Defaults restored.';
});

show();
