<p align="center">
  <img src="icons/icon128.png" width="96" alt="Full Page Screenshot icon">
</p>

<h1 align="center">Full Page Screenshot</h1>

<p align="center">
  A free Chrome extension that captures a whole web page, top to bottom, and saves it as PNG, JPG or PDF.
</p>

<p align="center">
  <a href="#install"><b>Install</b></a> ·
  <a href="#how-to-use-it"><b>How to use it</b></a> ·
  <a href="#what-it-cant-do"><b>What it can't do</b></a> ·
  <a href="#troubleshooting"><b>Troubleshooting</b></a> ·
  <a href="#for-developers"><b>For developers</b></a>
</p>

---

## What it does

- **Whole page in one image**, not just the part you can see
- **Three formats:** PNG, JPG with a quality slider, or PDF
- **Preview first:** see the result, then download it or copy it to the clipboard
- **Recent captures:** open your last 5 captures again from the popup
- **Clean results:** sticky headers and floating buttons aren't repeated down the page
- **Works with app-style pages** where only an inner part scrolls
- **Private:** screenshots stay on your computer

## Install

You need Google Chrome 110 or newer on a computer. The extension isn't in the Chrome Web Store, so you add it by hand. It takes about a minute.

1. **Download it:** [**FullPageScreenshot.zip**](https://github.com/404mahmud/full-page-screenshot/releases/latest/download/FullPageScreenshot.zip) (latest version). Older versions are on the [Releases page](https://github.com/404mahmud/full-page-screenshot/releases).
2. **Unzip it** into a folder you will keep. Chrome runs the extension from this folder, so don't move or delete it later.
3. **Open the extensions page.** Type `chrome://extensions` in Chrome's address bar and press Enter.
4. **Turn on Developer mode** with the switch at the top right.
5. **Click Load unpacked** and select the unzipped `FullPageScreenshot` folder: the one with the file `manifest.json` in it.
6. **Pin it.** Click the puzzle-piece icon next to the address bar, then the pin next to Full Page Screenshot.

<details>
<summary><b>How to update or remove it</b></summary>

- **Update:** download the latest ZIP and copy its files over the ones in your folder. Then open `chrome://extensions` and click the reload arrow on the extension's card.
- **Remove:** open `chrome://extensions` and click **Remove** on the extension's card. Files you have already saved stay where they are.

</details>

## How to use it

1. Open the page you want to capture.
2. Click the extension's icon, then **Capture entire page**. Or press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd>.
3. Keep the tab in front while the page scrolls. It takes about half a second per screen.
4. A preview opens in a new tab. Choose a format to download:

| Format | Good for |
|---|---|
| **PNG** | Best quality |
| **JPG** | Smaller files. Lower the quality to make them smaller still |
| **PDF** | Printing and sharing, as A4 pages, Letter pages or one long page |

The JPG quality setting also applies to PDFs. In PDFs with A4 or Letter pages, page breaks are moved to a blank gap where possible, so lines of text aren't cut in half.

| To do this | Use |
|---|---|
| Stop a capture | **Cancel** in the popup, or press the shortcut again |
| Paste into another app | **Copy image** in the preview, then <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| Open an earlier capture | Click it under **Recent captures** in the popup |
| Delete stored captures | **✕** next to a capture, or **Clear all** |

To change the shortcut, open `chrome://extensions/shortcuts`.

## What it can't do

- **Chrome's own pages**, such as `chrome://extensions`, and the Chrome Web Store: Chrome blocks extensions there.
- **Selectable text in PDFs:** the PDF contains pictures of the page.
- **Endless pages:** capture stops after 120 screens.
- **Very tall pages in one image:** they are saved as several PNG or JPG files, and can't be copied to the clipboard.

## Troubleshooting

- **"Manifest file is missing or unreadable":** you selected the wrong folder. Choose the one with `manifest.json` directly inside it.
- **"The tab was switched during capture":** stay on the tab until the preview opens, then try again.
- **A file on your computer can't be captured:** open `chrome://extensions`, click **Details** on the extension's card and turn on **Allow access to file URLs**.
- **The shortcut does nothing:** another extension may use it. Set a different one at `chrome://extensions/shortcuts`.
- **Some images are missing:** scroll through the page yourself first so they load, then capture again.

Something else? [Open an issue](https://github.com/404mahmud/full-page-screenshot/issues) and say what you did, what happened, and your Chrome version.

## Privacy and permissions

There is no account, no adverts and no tracking. Nothing is sent anywhere. The last 5 captures are kept inside Chrome so you can open them again. You can delete them from the popup, and removing the extension deletes them too.

| Permission | Why it is needed |
|---|---|
| `activeTab` | To capture the tab you are on, only when you ask |
| `scripting` | To scroll the page and hide repeated headers |
| `downloads` | To save the files |
| `storage`, `unlimitedStorage` | To keep your settings and recent captures, which can be large |

## For developers

Plain JavaScript (Manifest V3), with no build step and no dependencies. Edit a file, then reload the extension in `chrome://extensions`.

| Path | What it does |
|---|---|
| `manifest.json` | Extension definition and permissions |
| `background.js` | Service worker: scrolls step by step, takes the screenshots and opens the preview |
| `content/capture.js` | Runs in the page: finds what scrolls, loads lazy images, hides sticky elements and puts everything back |
| `popup/` | The window that opens from the icon |
| `result/` | The preview page: joins the pieces and exports them |
| `lib/pdf.js`, `lib/db.js` | PDF writer, and storage for recent captures |
| `icons/` | Toolbar icons |
| `tests/` | Automated tests |
| `.github/` | Builds and publishes a release |

<details>
<summary><b>Running the tests</b></summary>

You need Node.js and Google Chrome on Windows. The tests use a temporary Chrome profile, not yours.

```
node tests/e2e.mjs
```

Add a name to run one group: `floating`, `lazy`, `app`, `cancel` or `exports`.

</details>

<details>
<summary><b>Publishing a new version</b></summary>

1. Change `version` in `manifest.json`, for example to `1.2.0`, and commit it.
2. Optionally, write the release notes in `.github/release-notes/v1.2.0.md`.
3. Push a tag with the same number:

```
git tag v1.2.0
git push origin main v1.2.0
```

GitHub then builds `FullPageScreenshot.zip` and publishes the release. It stops if the tag and `manifest.json` don't match.

</details>

## Licence

[MIT](LICENSE). You are free to use, change and share this project, as long as you keep the copyright notice.
