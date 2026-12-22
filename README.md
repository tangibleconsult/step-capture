# StepCapture

Record a workflow in Chrome and get a step-by-step guide with annotated screenshots.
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

## Development

```bash
npm run watch                 # rebuild on change; reload the extension in chrome://extensions
node test/e2e.mjs             # end-to-end test in headless Chromium (needs Playwright)
```

Source lives in `extension/src/`:

| File | Role |
|---|---|
| `content.js` | Turns page interactions into step events; finds labels, selectors and sensitive fields |
| `background.js` | Recording state, screenshots, redaction, step merging, storage |
| `editor.js` | Library and guide editor |
| `ai.js` | Claude API call (structured JSON output) |
| `export.js` | Annotated images, Markdown, HTML, JSON |
| `print.js` | Print view used for PDF export |

## Notes and limits

- The API key is kept in `chrome.storage.local` and the request goes straight from the extension to the Claude API. Fine for a personal tool; for a team, route requests through a small server so the key isn't on every machine.
- Chrome allows about two screenshots per second, so very fast clicking may produce steps a moment late.
- Pages Chrome protects (the Chrome Web Store, `chrome://` pages) cannot be recorded.
- Content inside cross-origin iframes is not recorded yet.
