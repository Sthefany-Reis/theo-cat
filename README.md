# Theo 🐾

A little cat who lives on your Windows desktop, with **his own toy**, **Spotify controls** and
**Ask Theo**, which hands your questions to Claude or ChatGPT. No API key or paid account needed.

Theo walks along your taskbar, naps, stretches, plays with his ball of yarn, chases your mouse and
reacts when you click, pet or pick him up. When you're not using him, he settles down on one side
of the screen. Clicks anywhere except on Theo (or his toy) go straight through to the app
underneath, and he never takes keyboard focus.

## Using Theo

Right-click Theo (or his icon in the system tray). Click anywhere outside the menu to close it.

| Menu item | What it does |
|---|---|
| 💬 **Ask Theo…** | Type a question and open it in Claude or ChatGPT (see below). |
| 🎵 **Music…** | What's playing in the Spotify app, with Play/Pause, Previous, Next and Open Spotify. No login: it reads the Spotify app on this computer through Windows' media controls. Music keeps playing while you chat. |
| 🧶 **Toy** | His ball of yarn (on by default). He bats it about now and then; click it to flick it, or drag and throw it, and he'll chase it. Untick to put it away. |
| **Resting spot** | Where he settles when you haven't used him for 2 minutes (no clicks, petting, menus, Ask Theo or Music): **Right side** (default), **Left side**, or **Anywhere** to let him roam. Using him again wakes him up. |
| Switch coat · Call Theo here · Let's play! · Time for a nap · Chase my cursor · Coat · Size · Hide Theo | The original pet controls. The two built-in coats are **Classic Theo** and **Theo Clear**. |

## Ask Theo

Type a question beside Theo, choose **Ask with: Claude** or **ChatGPT**, and press **Enter**
(or **Ask in Claude ↗** / **Ask in ChatGPT ↗**). Theo opens that assistant's own website
(claude.ai or chatgpt.com) with the question already filled in, and your own account answers it:
**a free account works**, and paid plans work too. Theo needs no API key and nothing is billed
through Theo.

- **Open in:** *Theo's window* (the default) shows the site in its own window from Theo, so you
  can read the answer and keep chatting there; *Browser* opens it in your normal browser instead.
  Theo remembers both choices. If a site won't work inside Theo's window, use *Browser*.
- **Signing in to Theo's window:** the first time, sign in with your **email** (Apple and
  Microsoft sign-in work there too). Google doesn't allow its sign-in inside apps, so Theo
  explains and offers email or the browser. Claude and ChatGPT each keep their own sign-in; you
  stay signed in until you click **Sign out of Claude and ChatGPT in Theo**.
- **Recent questions:** your last 8 questions are listed; click one to put it back in the box,
  or **Clear** to delete the list. It's saved on this computer only (`ask-recent.json` in Theo's
  data folder). The answers themselves stay on the assistant's site.
- The question is also **copied**, so if it isn't filled in (or it's very long, which opens an
  empty chat instead), just press **Ctrl+V**.
- Shift+Enter adds a new line. Closing the window keeps an unsent question until Theo is quit.
- Theo sits down and shows his thinking dots (•••) for a moment as he hands the question over.
- To ask about a file (a CV, a PDF, some code), attach it on the site itself.

**Privacy and safety.** Theo doesn't call any AI service or store keys. The question goes to
Anthropic (Claude) or OpenAI (ChatGPT) only when it opens on their site, under your own account.
Theo's assistant windows are the real websites in a sandbox: they have no access to Theo or your
files (except ones you pick to attach), only that assistant's pages (and Apple/Microsoft sign-in)
load in them, and any other link opens in your browser. Questions opened in the browser can
appear in its history. Theo 2.0 could save an encrypted API key; later versions delete it on start.

## Install

Theo is for **Windows 10 and 11**. From the **Releases** page, download `Theo-<version>-Setup.exe`
(installs) or `Theo-<version>-Portable.exe` (just run it). If you used the app when it was called
"Tabby", installing Theo replaces it, and your settings, coats and sign-ins carry over. If Windows
SmartScreen says *"Windows protected your PC"*, click **More info → Run anyway** (the app isn't
signed with a paid certificate).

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
temporary data folder, a pretend Spotify player and local stand-in pages for claude.ai and chatgpt.com, and links
are recorded instead of opened.

GitHub Actions runs the tests on every push and pull request (unit tests on Linux and Windows,
end-to-end tests on Windows). Installers are only built from a `v*` tag or the "Run workflow"
button, and only after every test passes.

### Code map
- `src/cat.js`: the cat's brain and body (state machine, physics, personality, toy play, resting spot)
- `src/toy.js`: his ball of yarn (rolling, bouncing, flicked or thrown)
- `src/main.js`: overlay windows, click-through, tray/menu, Music card and Ask Theo windows, IPC
- `src/renderer/`: draws the cat on each monitor's overlay
- `src/sprites.js`: loads and measures sprite sheets ("coats")
- `src/media.js`: reads and controls the Spotify app without a login
- `src/handoff.js`: Ask Theo helpers: the Claude/ChatGPT links, recent questions, which pages stay in Theo’s windows
- `src/migrate.js`: brings settings over from when the app was called "Tabby"
- `src/ui/`: the Music card and the Ask Theo window
