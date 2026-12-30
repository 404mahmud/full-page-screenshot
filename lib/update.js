// Tells the user about new releases. The extension is installed from a ZIP, so Chrome
// doesn't update it. Asks GitHub for the latest version at most once a day.
import { getSettings } from './settings.js';

const LATEST_API = 'https://api.github.com/repos/404mahmud/full-page-screenshot/releases/latest';
export const RELEASE_PAGE = 'https://github.com/404mahmud/full-page-screenshot/releases/latest';
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60 * 60 * 1000;

function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

// The newer version to tell the user about, or null.
export async function availableUpdate() {
  const { updateCheck } = await getSettings();
  const { latestVersion, dismissedVersion } = await chrome.storage.local.get(['latestVersion', 'dismissedVersion']);
  if (!updateCheck || !latestVersion || latestVersion === dismissedVersion) return null;
  return isNewer(latestVersion, chrome.runtime.getManifest().version) ? latestVersion : null;
}

export const dismissUpdate = (version) => chrome.storage.local.set({ dismissedVersion: version });

export async function checkForUpdate() {
  const { updateCheck } = await getSettings();
  // Copies from a store are updated by Chrome.
  if (!updateCheck || chrome.runtime.getManifest().update_url) return;
  const { nextUpdateCheck = 0 } = await chrome.storage.local.get('nextUpdateCheck');
  const now = Date.now();
  // The second test copes with a clock that was wrong before.
  if (now < nextUpdateCheck && nextUpdateCheck <= now + DAY_MS) return;
  await chrome.storage.local.set({ nextUpdateCheck: now + RETRY_MS });
  const res = await fetch(LATEST_API, { credentials: 'omit', cache: 'no-store' });
  if (!res.ok) return;
  const version = /^v?(\d+(?:\.\d+){0,3})$/.exec((await res.json()).tag_name)?.[1];
  if (version) await chrome.storage.local.set({ latestVersion: version, nextUpdateCheck: now + DAY_MS });
}
