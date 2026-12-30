// User settings, shared by every part of the extension. Kept in chrome.storage.local.

export const DEFAULTS = {
  afterCapture: 'preview', // 'preview', or save straight away as 'png', 'jpg' or 'pdf'
  jpgQuality: 92,
  pdfLayout: 'a4',
  filenamePattern: '{title} {date} {time}',
  pageDetails: false, // print the page title, address and capture time above the image
  selectableText: true,
  pdfLinks: true,
  contextMenu: true,
  updateCheck: true, // ask GitHub once a day for the latest version
  delay: 0, // seconds
};

const ALLOWED = {
  afterCapture: ['preview', 'png', 'jpg', 'pdf'],
  pdfLayout: ['a4', 'letter', 'single'],
  delay: [0, 3, 5, 10],
};

function isValid(key, value) {
  if (ALLOWED[key]) return ALLOWED[key].includes(value);
  if (key === 'jpgQuality') return Number.isFinite(value) && value >= 40 && value <= 100;
  if (key === 'filenamePattern') return typeof value === 'string' && value.trim() !== '';
  return typeof value === typeof DEFAULTS[key];
}

export async function getSettings() {
  const saved = await chrome.storage.local.get(Object.keys(DEFAULTS));
  const settings = { ...DEFAULTS };
  for (const key of Object.keys(DEFAULTS)) {
    if (isValid(key, saved[key])) settings[key] = saved[key];
  }
  return settings;
}

export function setSettings(changes) {
  return chrome.storage.local.set(changes);
}

export function buildFilename(pattern, { title, url, createdAt }) {
  const d = new Date(createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  let site = '';
  try {
    site = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    // no usable address
  }
  const values = {
    title: (title || '').slice(0, 80),
    site,
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`,
  };
  const name = pattern
    .replace(/\{(title|site|date|time)\}/g, (_, key) => values[key])
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 150)
    .replace(/^[\s.~]+|[\s.~]+$/g, ''); // Chrome rejects names that start or end with these
  return name || 'screenshot';
}
