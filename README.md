<p align="center">
  <img src="icons/icon128.png" width="96" alt="Full Page Screenshot icon">
</p>

<h1 align="center">Full Page Screenshot</h1>

<p align="center">
  A free Chrome extension that captures a whole web page, top to bottom, lets you mark it up, and saves it as PNG, JPG or PDF.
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

- **Whole page in one image**, or just the visible part, an area you select or one element, such as a long table
- **Three formats:** PNG, JPG with a quality slider, or PDF with selectable text and working links
- **Hide banners and ads** before you capture
- **Several tabs at once**, as one PDF or separately
- **Edit before saving:** crop, add arrows, boxes, text, numbers, highlights and drawings, and blur or black out private details
- **Preview first**, or save every capture straight away
- **Tells you about new versions**, so you don't have to look for them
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

- **Update:** when a new version is out, the icon shows **NEW** and the popup has a link to it. Download the latest ZIP and copy its files over the ones in your folder. Then open `chrome://extensions` and click the reload arrow on the extension's card.
- **Remove:** open `chrome://extensions` and click **Remove** on the extension's card. Files you have already saved stay where they are.

</details>

## How to use it

1. Open the page you want to capture.
2. Click the extension's icon and choose what to capture:

| Button | What it captures | Shortcut |
|---|---|---|
| **Capture entire page** | The whole page, top to bottom | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> |
| **Visible part** | What is on screen now | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>V</kbd> |
| **Select area** | The box you drag on the screen | <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> |
| **Pick element** | The part of the page you click, however long it is | |
| **Hide parts first** | The page without the parts you click away | |

The same choices are in the menu when you right-click a page.

3. For an entire page, keep the tab in front while it scrolls. It takes about half a second per screen.
4. A preview opens in a new tab. Edit the picture if you like, then choose a format to download:

| Format | Good for |
|---|---|
| **PNG** | Best quality |
| **JPG** | Smaller files. Lower the quality to make them smaller still |
| **PDF** | Printing and sharing, as A4 pages, Letter pages or one long page |

The JPG quality setting also applies to PDFs. In PDFs with A4 or Letter pages, page breaks are moved to a blank gap where possible, so that lines, pictures, paragraphs and table rows stay in one piece. Something taller than a page still has to be split.

| To do this | Use |
|---|---|
| Capture several tabs | Hold <kbd>Ctrl</kbd> and click the tabs, then choose **One PDF** or **Separately** in the popup |
| Choose a larger or smaller element | <kbd>↑</kbd> or <kbd>↓</kbd> while picking or hiding |
| Stop a capture | **Cancel** in the popup, or press the shortcut again |
| Capture an open menu | Set **Start after** in the popup, then open the menu. **Visible part** works best |
| Paste into another app | **Copy image** in the preview, then <kbd>Ctrl</kbd>+<kbd>V</kbd> |
| Open an earlier capture | Click it under **Recent captures** in the popup |
| Delete stored captures | **✕** next to a capture, or **Clear all** |

To change the shortcuts, open `chrome://extensions/shortcuts`.

### Edit the picture

Pick a tool above the preview, then drag on the picture: **Crop**, **Arrow**, **Box**, **Highlight**, **Pen**, **Blur** or **Black out**. **Text** and **Number** need only a click, and numbers count up by themselves. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes a step, and **Reset** removes all edits.

- For passwords and other secrets, use **Black out**. It hides everything, while a blur still shows rough colours.
- Text and links you blur or black out are also left out of the PDF.
- Edits apply to the files you save. The stored capture stays unedited, and closing the preview discards the edits.

### Settings

Click **Settings** in the popup to save captures straight away without a preview, name your files, add the page address and date above the image, or turn off selectable text, links, the right-click menu or the check for new versions.

## What it can't do

- **Chrome's own pages**, such as `chrome://extensions`, and the Chrome Web Store: Chrome blocks extensions there.
- **Some text in PDFs:** text in pictures, form fields and embedded frames can't be selected. Text behind something, such as a cookie banner, can still be found. Use **Hide parts first** to remove the banner itself.
- **Select an area larger than the screen:** use **Pick element**, or capture the entire page and use **Crop**.
- **Install updates by itself:** Chrome only does that for extensions from its store.
- **More than 20 tabs at once.**
- **Endless pages:** capture stops after 120 screens.
- **Very tall pages in one image:** they are saved as several PNG or JPG files, and can't be copied to the clipboard.

## Troubleshooting

- **"Manifest file is missing or unreadable":** you selected the wrong folder. Choose the one with `manifest.json` directly inside it.
- **"The tab was switched during capture":** stay on the tab until the preview opens, then try again.
- **A file on your computer can't be captured:** open `chrome://extensions`, click **Details** on the extension's card and turn on **Allow access to file URLs**.
- **The icon shows ERR:** open the popup to see what went wrong.
- **A shortcut does nothing:** another extension may use it. Set a different one at `chrome://extensions/shortcuts`.
- **Some images are missing:** scroll through the page yourself first so they load, then capture again.

Something else? [Open an issue](https://github.com/404mahmud/full-page-screenshot/issues) and say what you did, what happened, and your Chrome version.

## Privacy and permissions

There is no account, no adverts and no tracking. Your captures are never sent anywhere.

Once a day, the extension asks GitHub for the number of the latest version. As with any website, GitHub sees your IP address, but nothing about you or your captures is sent. You can turn this off in **Settings**.

The last 5 captures, with their text and links and without your edits, are kept inside Chrome so you can open them again. You can delete them from the popup, and removing the extension deletes them too.

| Permission | Why it is needed |
|---|---|
| `activeTab` | To capture the tab you are on, only when you ask |
| `scripting` | To scroll the page and hide repeated headers |
| `downloads` | To save the files |
| `contextMenus` | To add the right-click menu |
| `offscreen` | To create files without opening the preview |
| `storage`, `unlimitedStorage` | To keep your settings and recent captures, which can be large |
| Access to all sites (optional) | To capture several tabs. Chrome asks the first time you do that, and you can remove it in **Settings** |

## For developers

Plain JavaScript (Manifest V3), with no build step and no dependencies. Edit a file, then reload the extension in `chrome://extensions`.

| Path | What it does |
|---|---|
| `manifest.json` | Extension definition and permissions |
| `background.js` | Service worker: scrolls step by step, takes the screenshots, and opens the preview or saves the file |
| `content/capture.js` | Runs in the page: finds what scrolls, loads lazy images, hides sticky elements, reads the text and links, and puts everything back |
| `content/select.js` | Runs in the page: the box for **Select area** |
| `content/pick.js` | Runs in the page: **Pick element** and **Hide parts first** |
| `popup/` | The window that opens from the icon |
| `result/` | The preview page and its editor |
| `options/` | The settings page |
| `offscreen/` | Hidden page that saves files without a preview |
| `lib/render.js` | Joins the pieces, applies the edits and exports the files |
| `lib/pdf.js`, `lib/blankfont.js` | PDF writer, and the invisible font for selectable text |
| `lib/update.js` | Looks for a new version |
| `lib/settings.js`, `lib/db.js` | Settings, and storage for recent captures |
| `icons/` | Toolbar icons |
| `tests/` | Automated tests |
| `.github/` | Builds and publishes a release |

<details>
<summary><b>Running the tests</b></summary>

You need Node.js and Google Chrome on Windows. The tests use a temporary Chrome profile, not yours.

```
node tests/e2e.mjs
```

Add a name to run one group: `floating`, `lazy`, `app`, `cancel`, `exports`, `visible`, `area`, `instant`, `words`, `editor`, `settings`, `pdf`, `element`, `hide`, `tabs`, `menu`, `update`, `tools` or `toolbar`.

</details>

<details>
<summary><b>Publishing a new version</b></summary>

1. Change `version` in `manifest.json`, for example to `1.4.0`, and commit it.
2. Optionally, write the release notes in `.github/release-notes/v1.4.0.md`.
3. Push a tag with the same number:

```
git tag v1.4.0
git push origin main v1.4.0
```

GitHub then builds `FullPageScreenshot.zip` and publishes the release. It stops if the tag and `manifest.json` don't match.

</details>

## Licence

[MIT](LICENSE). You are free to use, change and share this project, as long as you keep the copyright notice.
