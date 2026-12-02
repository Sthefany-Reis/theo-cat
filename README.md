# Theo 🐾

A little cat who lives on your Windows desktop, with **his own toy**, **Spotify controls** and
**Ask Theo**, his own chat, answered by Gemini with your own free API key.

Theo walks along your taskbar, naps, stretches, plays with his ball of yarn, chases your mouse and
reacts when you click, pet or pick him up. When you're not using him, he settles down on one side
of the screen. Clicks anywhere except on Theo (or his toy) go straight through to the app
underneath, and he never takes keyboard focus.

## Using Theo

Right-click Theo (or his icon in the system tray). Click anywhere outside the menu to close it.
The first time Theo starts, a **How to use Theo** page explains all of this; open it again any
time from the menu (**❓ How to use Theo…**).

| Menu item | What it does |
|---|---|
| 💬 **Ask Theo…** | Theo's own chat: type a question and the answer appears right there (see below). |
| 🎵 **Music…** | What's playing in Spotify, the app or the website (open.spotify.com in Chrome, Edge, Firefox…), with Play/Pause, Previous, Next and buttons to open the Spotify app, the Spotify website or **YouTube**. No login: it reads Windows' media controls. While the app isn't playing, whatever plays in a browser is shown, with the video's or song's title, and Theo dances to it; the card says which site when it can tell from the browser's window title ("On YouTube in Chrome"; a song in a background tab is just "Playing in Chrome"). Music keeps playing while you chat. While music plays, notes float up and Theo dances (most of the time, even at his resting spot; not during a focus session); hover the mouse over him to see the song's name, and a new song gets a "now playing" bubble (both can be switched off in Settings). |
| ⏱ **Focus timer…** | A focus session (25 minutes by default): a small clock floats above Theo while he naps beside you; then wakes up, stretches, meows and a Windows notification says it's break time (5 minutes). Pause, skip the break or stop any time; the card counts today's sessions. |
| ⏰ **Reminders…** | “at 3pm submit the form”, “in 20 minutes take the washing out”, “tomorrow at 9 book the dentist”, “on Friday evening call Gran”, “in 2 days pay the rent” (or type “remind me …” in Ask Theo). When it’s due, Theo gets up, a yellow tag with the reminder stays above him until you click him (or the tag), he meows, and a notification appears. Saved on this computer. If Theo is closed when one is due, Windows' Task Scheduler opens him for it (one task, "Theo reminder wake-up", that he moves or removes himself); if the computer was off, it comes when it's next on, marked as missed. 📅 beside a reminder adds it to Google Calendar, so it reaches your phone too. |
| 🤫 **Quiet mode** | Theo calms right down: no chasing, zoomies, dancing, music notes, song names, toy play or break nudges (reminders still come). |
| ⚙ **Settings…** | Everything in one place: size, coat, chase, toy, resting spot, Start with Windows, focus and break lengths (typed in minutes), music reactions, your Gemini key and recent questions. Theo's meow for reminders and the focus timer can be switched off here. Changes apply straight away. |
| 🧶 **Toy** *(in Settings)* | His ball of yarn (on by default). He bats it about now and then; click it to flick it, or drag and throw it, and he'll chase it. Untick to put it away. |
| **Resting spot** *(in Settings)* | Where he settles when you haven't used him for 2 minutes (no clicks, petting, menus, Ask Theo or Music): **Right side** (default), **Left side**, or **Anywhere** to let him roam. Using him again wakes him up. |
| *(on Theo himself)* | Click him and he reacts. **Press and hold** to pick him up and move him; let go to drop or throw him. When he's asleep, a single click just makes him stir: **double-click** to wake him up. |
| Call Theo here · Let's play! · Time for a nap · Hide Theo | The original pet controls. The two built-in coats are **Classic Theo** and **Theo Clear**. |

## Keyboard shortcut

- **Ctrl+Alt+T** opens Ask Theo from anywhere.
- It can be switched off in Settings; if another app already uses it, Settings says so.

## Gentle break nudges

Off by default (0). In Settings, type how often in minutes (for example 20): after that much use, Theo stretches
and suggests looking away for 20 seconds. Time away from the computer (5 minutes without typing or
moving the mouse) counts as a break, and focus sessions have their own breaks.

## Ask Theo

Theo's own chat. Type a question and press **Enter**: the answer streams into the chat, nicely
formatted (lists, tables, code blocks with **Copy**), answered by Google's **Gemini** with **your
own free API key**. Follow-up questions continue the conversation; **Stop** cuts an answer short;
**✎** starts a new chat. Everything happens in that one window; links in answers open in your
browser. The window starts at a quarter of your screen (half as wide and half as tall).

**Setting it up (once, about two minutes, free):**

1. Right-click Theo → **Ask Theo…**. Until a key is added, the setup screen shows instead of the chat.
2. Click **Google AI Studio**, sign in with your Google account, and choose **Get API key → Create
   API key**. No card or payment is needed.
3. Paste the key and click **Save key**. Theo checks it with Google, then stores it **encrypted by
   Windows** on this computer. To change or remove it: **⚙** in the chat.

**Sharing Theo:** each person adds their **own** key. Never put a key inside the app or share yours:
anyone with it could use your free quota under your Google account.

**Good to know.** Your questions go to Google to be answered. On the free tier, Google may use them
to improve its products, so leave out anything private. The free tier has limits per minute and per
day (Theo explains when you hit one and puts your question back; a note under the box shows today's questions and when the limit resets, with a link to your exact limits in AI Studio), Google requires users to be 18 or
over, and the free tier isn't offered in every country. Gemini here has no web access (Google's free keys don't include Google Search), with one exception: **the weather**. Ask "what's the weather tomorrow in Nottingham?" and Theo fetches the 16-day forecast himself (for further ahead, like "in March", he looks up last year's weather then, as a rough idea) from [Open-Meteo](https://open-meteo.com/) (free, no key; only the place name and its coordinates are sent there), then Gemini answers from it. Ask about a country or state ("weather in Texas") and he uses its main city, saying the weather varies; a place name shared by several towns picks the one in your own country unless the other is a big city. Theo remembers the last place, so "will it rain later?" works next time. If Google's top free model is busy or out of free quota, Theo switches to another free model by himself. Theo uses
Gemini 4 Hydrogen and moves to another free model if Google retires it. The chat shows answers as
text only (never runs anything in them). Recent questions are saved on this computer only
(`ask-recent.json`), and **Clear** in a new chat deletes them.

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
temporary data folder, a pretend Spotify player and a local stand-in for Google's Gemini API, and links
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
- `art/` + `tools/make-sprites.js`: the drawings of Theo playing with his yarn and dancing, and of the
  yarn ball itself, and the tool that turns them into the toy and dance rows of each coat and
  `sprites/yarn.png` (`npx electron tools/make-sprites.js`)
- `src/media.js`: reads and controls Spotify (app or website) without a login
- `src/gemini.js`: Ask Theo's chat: Gemini API requests, streaming, Stop, follow-ups, errors
- `src/weather.js`: spots weather questions and fetches the forecast from Open-Meteo for Gemini to answer from
- `src/keystore.js`: the user's Gemini key, encrypted with Windows' protection (`safeStorage`)
- `src/recent.js`, `src/usage.js`: Ask Theo's recent questions, and today's use (Google's day, reset at midnight Pacific)
- `src/focus.js`: the focus timer's clock (focus, break, pause, sessions today)
- `src/migrate.js`: brings settings over from when the app was called "Tabby"
- `src/shared/markdown.js`: turns answers into safe formatted text (never HTML)
- `src/ui/`: the Music card and the Ask Theo window
