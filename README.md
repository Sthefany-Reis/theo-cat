# Theo 🐾

A little cat who lives on your Windows desktop, with **Spotify controls** and
**Ask Theo**, a general-purpose AI assistant.

Theo walks along your taskbar, naps, stretches, plays, chases your mouse and reacts
when you click, pet or pick him up. Clicks anywhere except on Theo go straight through to the
app underneath, and he never takes keyboard focus.

## Using Theo

Right-click Theo (or his icon in the system tray):

| Menu item | What it does |
|---|---|
| 💬 **Ask Theo…** | Opens a chat window beside him (see below). |
| 🎵 **Music…** | What's playing in the Spotify app, with Play/Pause, Previous, Next and Open Spotify. No login: it reads the Spotify app on this computer through Windows' media controls. Music keeps playing while you chat. |
| Switch coat · Call Theo here · Let's play! · Time for a nap · Chase my cursor · Coat · Size · Hide Theo | The original pet controls. |

## Ask Theo

One conversation where you can ask anything and follow up naturally ("make that shorter",
"explain line 12"):

- **Questions:** explanations that adapt ("explain C++ pointers as if I'm ten, then show me a small example").
- **Writing:** draft, rewrite, shorten, proofread, change tone. Rewritten text comes in its own box with a **Copy** button.
- **Files:** attach with **📎 Attach** or drag and drop: **PDF, DOCX, TXT, CSV and source code**. You see the filenames (and any problems) before sending and can remove them. Theo refers to pages, headings, rows or line numbers. Unsupported formats, unreadable files and anything left out for size are named on the file and in the answer.
- **Code:** explanations, error help, fixes and reviews, in formatted blocks with **Copy**. Suggestions stay in the chat; nothing is run.

Enter sends, Shift+Enter adds a new line. Answers stream in; **Stop** cancels; **✎** starts a new
chat. Closing the window keeps the conversation (and any unsent text) until Theo is quit. While
he's answering, Theo sits down and thinks (•••).

### Setting up the AI (one time)

Ask Theo uses **Claude** (`claude-opus-5-5`) through Anthropic's API with **your own API key**.
No key is bundled in the app. Usage is billed to your Anthropic account.

1. Create a key at <https://console.anthropic.com/settings/keys>.
2. Right-click Theo → **Ask Theo…**, paste the key and click **Save key**. Theo checks it with
   Anthropic first (no charge) and then stores it **encrypted by Windows** (DPAPI, via
   Electron `safeStorage`), never in plain text.
3. To change or remove it: **⚙** in the chat window → **Remove saved key**.

**Privacy.** The messages you send and the contents of files you attach are sent to Anthropic to
generate replies. Theo only reads files you attach yourself. Text inside attachments is treated as
document content, never as instructions. Theo has no web access and won't claim to have checked
anything online. All calls are made from Electron's main process; the chat page never sees the key.

If a request is declined on safety grounds, the API automatically retries it on a fallback model
(Anthropic's server-side fallback).

Missing keys, rejected keys, rate limits, an overloaded service and connection problems are
explained in the chat; if a message couldn't be sent, your text and files are put back in the box.

## Install

Theo is for **Windows 10 and 11**. From the **Releases** page, download `Tabby-<version>-Setup.exe`
(installs) or `Tabby-<version>-Portable.exe` (just run it). The files keep the name "Tabby" so
existing settings carry over. If Windows SmartScreen says *"Windows protected your PC"*,
click **More info → Run anyway** (the app isn't signed with a paid certificate).

## For the developer

```bash
npm install
npm start           # run it (Windows: npx electron .)
npm test            # unit tests, then the Electron end-to-end tests
npm run test:unit   # fast unit tests (node:test)
npm run test:e2e    # drives the real windows; screenshots in tests/output/
npm run dist:win    # build Windows installers into dist/
```

The tests never touch your real data, music or AI account: they run with a temporary data folder,
a pretend Spotify player and a local stand-in for the Anthropic API (`tests/mock-anthropic.js`)
that streams answers in the real format and can imitate rate limits, overload, a bad key, a dropped
connection, a slow answer (for Stop) and a refusal.

GitHub Actions runs the tests on every push and pull request (unit tests on Linux and Windows,
end-to-end tests on Windows). Installers are only built from a `v*` tag or the "Run workflow"
button, and only after every test passes.

### Code map
- `src/cat.js`: the cat's brain and body (state machine, physics, personality, thinking animation)
- `src/main.js`: overlay windows, click-through, tray/menu, Music card and chat windows, IPC
- `src/renderer/`: draws the cat on each monitor's overlay
- `src/sprites.js`: loads and measures sprite sheets ("coats")
- `src/media.js`: reads and controls the Spotify app without a login
- `src/ai.js`: Ask Theo: the conversation, streaming, Stop, errors (Anthropic SDK)
- `src/attachments.js`: turns attached files into request content (PDF, DOCX, CSV, code, text)
- `src/keystore.js`: the user's API key, encrypted with `safeStorage`
- `src/ui/`: the Music card and the chat window; `src/shared/markdown.js` renders replies safely
