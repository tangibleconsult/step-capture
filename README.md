# StepCapture

Record a workflow in Chrome, or in any Windows program with the desktop app, and get a step-by-step guide with annotated screenshots.
Built for writing SOPs for people and runbooks for AI agents.

## What it does

- **Records** clicks, typing, dropdown choices, Enter presses and address-bar navigation as steps, each with a screenshot of the tab at that moment.
- **Highlights** the element you clicked (editable: drag on the screenshot to redraw, click to remove).
- **Redacts** sensitive fields in screenshots and never stores their values (passwords, card numbers, tokens, anything labelled like a secret, or any element marked `data-sc-redact`). Settings can switch to blurring every text field.
- **Edits**: rename and describe steps, drag or arrow to reorder, delete with undo, add tips/warnings/notes, add text-only steps, hide screenshots.
- **Writes with Claude**: one click rewrites every step title and description plus the guide title and summary, using the step data and screenshots.
- **Two audiences**:
  - *SOP for people*: plain imperative steps.
  - *AI agent guide*: each step also keeps its URL, CSS selector, value to enter, and an "Expected" check, so an agent can act and verify.
- **Exports** PDF (print to PDF), a self-contained HTML page (images embedded, shareable as a single file), Markdown (zip with an `images/` folder) and JSON (full backup, re-importable).

Everything is stored locally in the browser (IndexedDB). Nothing leaves your machine except the Claude API request when you click **Write with Claude**.

## Install (developer mode)

```bash
npm install
npm run build        # outputs dist/
```

1. Open `chrome://extensions`, turn on **Developer mode**.
2. Click **Load unpacked** and choose the `dist/` folder.
3. Pin StepCapture to the toolbar.

## Use

1. Go to the page where the workflow starts. Click the StepCapture button, then **Start recording** (or press `Alt+Shift+R`).
2. Do the task. A small "Recording" pill shows in the corner (it is kept out of screenshots).
3. Click **Stop & edit**. The editor opens with your steps.
4. Open **Settings** and paste an Anthropic API key to use **Write with Claude** (default model: Claude Opus 5.5).
5. Choose **SOP for people** or **AI agent guide**, tidy up, then **Export**.

## Desktop app (Windows)

Records clicks, typing and shortcuts in any program, including browsers, across all your monitors. It has the same editor and exports as the extension. No API key is needed except for **Write with Claude**.

1. Run `StepCapture-Setup-<version>.exe`. It is not code-signed, so Windows SmartScreen warns first: choose **More info > Run anyway**.
2. Press **Record** (or `Ctrl+Alt+R`) and do the task. A small bar with **Pause** and **Stop** stays on screen and is kept out of the screenshots.
3. Press **Stop**. The guide opens with steps such as *Click the "Save order" button*.

By default each screenshot shows the entire monitor you clicked on. **Settings** can limit screenshots to the program window, or recording to one monitor.

- Mouse and keyboard are only watched while recording. Key presses only signal that typing happened; the text is read from the field itself, and never from password or secret-looking fields.
- Control names come from Windows UI Automation. A program that doesn't provide them (some games, remote desktops, custom-drawn apps) gives steps that name the window instead.
- Fields that look sensitive are blurred, but other private things on screen are not. Use **Blur** on a step's image, and check images marked ⚠.
- Programs running as administrator can only be recorded if StepCapture is too.
- Guides in the app and in the extension are separate. Move one with **Export > JSON backup** and **Import JSON**.

The installer is built and tested on Windows by the *Desktop app* GitHub workflow (`StepCapture-Setup` artifact). To build it yourself on Windows: `npm install && npm run package`.

## Development

```bash
npm run watch                 # rebuild on change; reload the extension in chrome://extensions
node test/e2e.mjs             # end-to-end test in headless Chromium (needs Playwright)
npm run desktop               # run the desktop app from source
npm test                      # desktop recorder unit tests
node desktop/test/e2e.mjs     # desktop end-to-end test with real input (moves the mouse)
```

Source lives in `extension/src/`:

| File | Role |
|---|---|
| `content.js` | Turns page interactions into step events; finds labels, selectors and sensitive fields |
| `background.js` | Recording state and screenshots in Chrome |
| `recorder-core.js` | Step merging, screenshot redaction and storage (shared with the desktop app) |
| `platform.js` | What the shared pages need from Chrome; the desktop version is `desktop/ui/platform.js` |
| `editor.js` | Library and guide editor |
| `ai.js` | Claude API call (structured JSON output) |
| `export.js` | Annotated images, Markdown, HTML, JSON |
| `print.js` | Print view used for PDF export |

The desktop app lives in `desktop/`: `src/main.js` (windows and recording control), `src/session.js` (input events to steps), `ui/recorder.js` (screen capture), `native/UiaHelper.cs` (names of controls on Windows).

## Notes and limits

- The API key is kept in `chrome.storage.local` and the request goes straight from the extension to the Claude API. Fine for a personal tool; for a team, route requests through a small server so the key isn't on every machine.
- Chrome allows about two screenshots per second, so very fast clicking may produce steps a moment late.
- Pages Chrome protects (the Chrome Web Store, `chrome://` pages) cannot be recorded.
- Content inside cross-origin iframes is not recorded yet.
