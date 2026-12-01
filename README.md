# Theo 🐾

A little cat who lives on your Windows desktop, with **Spotify controls** and
**Ask Theo**, which hands your questions to Claude. No API key or paid account needed.

Theo walks along your taskbar, naps, stretches, plays, chases your mouse and reacts
when you click, pet or pick him up. Clicks anywhere except on Theo go straight through to the
app underneath, and he never takes keyboard focus.

## Using Theo

Right-click Theo (or his icon in the system tray):

| Menu item | What it does |
|---|---|
| 💬 **Ask Theo…** | Type a question and open it in Claude (see below). |
| 🎵 **Music…** | What's playing in the Spotify app, with Play/Pause, Previous, Next and Open Spotify. No login: it reads the Spotify app on this computer through Windows' media controls. Music keeps playing while you chat. |
| Switch coat · Call Theo here · Let's play! · Time for a nap · Chase my cursor · Coat · Size · Hide Theo | The original pet controls. |

## Ask Theo

Type a question beside Theo and press **Enter** (or **Ask in Claude ↗**). Theo opens
**claude.ai** with the question already filled in, and your own Claude account answers it:
**a free account works**, and Pro or Max works too. Theo needs no API key and nothing is billed
through Theo.

- **Open in:** *Theo's window* (the default) shows Claude in its own window from Theo, so you can
  read the answer and keep chatting there; *Browser* opens it in your normal browser instead.
  Theo remembers your choice.
- **Signing in to Theo's window:** the first time, sign in with your **email**.
  Google and Apple sign-in open in the browser instead, so they won't sign in Theo's
  window. You stay signed in until you click **Sign out of Claude in Theo**.
- **Recent questions:** your last 8 questions are listed; click one to put it back in the box,
  or **Clear** to delete the list. It's saved on this computer only (`ask-recent.json` in Theo's
  data folder). The answers themselves stay in Claude.
- The question is also **copied**, so if it isn't filled in (or it's very long, which opens an
  empty chat instead), just press **Ctrl+V** in Claude.
- Shift+Enter adds a new line. Closing the window keeps an unsent question until Theo is quit.
- Theo sits down and shows his thinking dots (•••) for a moment as he hands the question over.
- To ask about a file (a CV, a PDF, some code), attach it in Claude itself.

**Privacy and safety.** Theo doesn't call any AI service or store keys. The question goes to
Anthropic only when it opens in Claude, under your Claude account. Theo's Claude window is the
real claude.ai website in a sandbox: it has no access to Theo or your files (except ones you pick
to attach), only Claude and Anthropic pages load in it, and any other link opens in your browser.
Questions opened in the browser can appear in its history. Theo 2.0 could save an encrypted API
key; this version deletes it on start.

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

The tests never touch your real data, music, browser or Claude account: they run with a
temporary data folder, a pretend Spotify player and a local stand-in page for claude.ai, and links
are recorded instead of opened.

GitHub Actions runs the tests on every push and pull request (unit tests on Linux and Windows,
end-to-end tests on Windows). Installers are only built from a `v*` tag or the "Run workflow"
button, and only after every test passes.

### Code map
- `src/cat.js`: the cat's brain and body (state machine, physics, personality, thinking animation)
- `src/main.js`: overlay windows, click-through, tray/menu, Music card and Ask Theo windows, IPC
- `src/renderer/`: draws the cat on each monitor's overlay
- `src/sprites.js`: loads and measures sprite sheets ("coats")
- `src/media.js`: reads and controls the Spotify app without a login
- `src/handoff.js`: Ask Theo helpers: the claude.ai link, recent questions, which pages stay in Theo’s Claude window
- `src/ui/`: the Music card and the Ask Theo window
