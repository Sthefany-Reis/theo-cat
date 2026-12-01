# Tabby 🐾

A little cat that lives on your desktop, for **Windows and macOS**.

Tabby walks and runs along your taskbar (or Dock), naps, stretches, plays, chases your mouse
cursor, and reacts when you click, pet, or pick it up. It stays on top of your apps without
getting in the way: clicks anywhere except on the cat itself go straight through to whatever
is underneath, and it never takes keyboard focus.

## Install

Download the file for your computer from the **Releases** page:

| Computer | File |
|---|---|
| Windows | `Tabby-x.y.z-Setup.exe` (installs) or `Tabby-x.y.z-Portable.exe` (just run it) |
| Mac (Intel or Apple Silicon) | `Tabby-x.y.z-mac-universal.dmg` |

### Windows
Run the installer. If Windows SmartScreen says *"Windows protected your PC"*, click
**More info → Run anyway** (the app isn't signed with a paid certificate).

### Mac
1. Open the `.dmg` and drag **Tabby** into **Applications**.
2. Open Tabby. macOS will refuse the first time because the app isn't from the App Store or
   notarized by Apple. Click **Done** (not "Move to Trash").
3. Go to **System Settings → Privacy & Security**, scroll down, and click **Open Anyway** next
   to the message about Tabby, then confirm. You only do this once.

   *Alternative (Terminal):* `xattr -dr com.apple.quarantine /Applications/Tabby.app`

Tabby has no Dock icon on the Mac. It lives in the **menu bar** (top right of the screen).

## Playing with Tabby

| You do | Tabby does |
|---|---|
| nothing | wanders, has zoomies, sits, plays, stretches, gets tired and naps on the taskbar/Dock |
| move the mouse quickly nearby | notices it (!) and chases it, pouncing when it's above |
| rest or stroke the cursor on it | purrs with eyes closed and floating hearts |
| click it | purrs, hops, or sits down to play. Startles awake if sleeping. Click too much and it runs off! |
| drag it | picks it up. Fling it and it flies, bounces off the screen edges and lands |
| right-click it, or the tray / menu bar icon | the menu |

**Menu:** switch coat, call Tabby to the cursor, play, nap, chase on/off, size, hide,
start at login, quit.

## Study & placement assistant

Right-click the cat (or the tray icon) for everything. Panels open next to the cat and close with
**×** or **Esc**. Alerts never take keyboard focus, so they can't interrupt your typing. Dates are
DD/MM/YYYY and times are 24-hour, in your computer's time zone. Everything is saved on this computer.

| Menu item | What it does |
|---|---|
| **Remind me about this…** | Title, date, time and an optional website, file or folder. Quick options (*In 30 minutes*, *Tomorrow morning*…) show the exact time before you save. A link you just copied is filled in for you. When it's due you get a Windows notification with **Open / Snooze / Done** (and the same buttons next to the cat). Reminders that came due while Tabby was closed are shown once when it starts. |
| **What's due next?** | Your next three deadlines in date order, overdue ones in red. Add, edit, complete, and filter by module or placement application. Each has a due date, a next action and a link or file. **Remind me** creates a reminder from the deadline without retyping it. |
| **Workspaces** | A named group of apps, files, folders and websites that open together (e.g. *C++ Lab*: Visual Studio, project folder, lab brief), with an optional Spotify playlist that can play automatically. |
| **Finish "…" session…** | Save a one-line *Next time, start here* note. It's shown the next time you open that workspace. |
| **Quick note** — **Ctrl+Alt+N** anywhere | A small note box: type, optionally tag (module/workspace), **Enter** to save and you're back where you were. Change the shortcut in Settings. **Notes…** lets you search and export to Markdown. |
| **Start 25-min focus** | Focus timer: Tabby stays calm (no zoomies or cursor-chasing), then tells you to take a break and stretches. |
| **Music…** | What's playing in the Spotify app, with play/pause, previous/next, **Share** (copies "🎵 Listening to *song* — *artist*" plus a Spotify link) and *Open Spotify*. No login or setup needed. Works with Spotify Free or Premium. |
| **Today** | A short briefing: overdue items, what's due this week, today's reminders (also shown at start-up; can be turned off). |
| **Settings…** | Spotify, quick-note shortcut, focus lengths, start-up briefing, data backup. |

### Spotify

**No setup needed.** Tabby reads the Spotify app you're already logged into on this computer,
through Windows' media controls (the system behind the volume-key media pop-up), or AppleScript on
a Mac. That's how the Music panel shows the song and controls playback. Nothing is sent anywhere,
and it works with Spotify Free.

A workspace playlist is opened in the Spotify app for you; you press Play there.

#### Optional: auto-play workspace playlists

To start a playlist from a workspace **by itself**, Tabby uses Spotify's Web API, which needs a
(free) Spotify developer app. Set it up under **Settings → Spotify → Optional: auto-play**.

Tabby signs in with Spotify's **Authorization Code + PKCE** flow, so there is **no client secret**
in the app. It asks only for `user-read-currently-playing`, `user-read-playback-state` and
`user-modify-playback-state`. The sign-in is stored encrypted with Windows' data protection
(Keychain on Mac), and **Disconnect** deletes it.

1. Go to <https://developer.spotify.com/dashboard>, log in and click **Create app**.
   Spotify requires the app owner to have **Spotify Premium** for apps in development mode.
2. Under **Redirect URIs** add exactly:
   ```
   http://127.0.0.1:43821/callback
   ```
   (Spotify no longer accepts `localhost`; it must be `127.0.0.1`.) If asked which APIs you'll
   use, choose **Web API**. Save.
3. Copy the app's **Client ID** (not the Client Secret) into Tabby → **Settings → Spotify**, then
   click **Connect Spotify** and approve in the browser.
4. In development mode, add each Spotify account that will use it under **User Management**
   (up to 5 people).

Auto-play through the Web API needs **Spotify Premium** and an active Spotify device. If either is
missing, Tabby says so and offers to open the playlist in the Spotify app instead. Everything
else in Tabby works without it, or offline.

## Coats (other cats)

Tabby comes with two coats. To add your own, choose **Coat → Open coats folder…** and drop in
a sprite sheet: a `.png` plus a `.json` describing it (same format as the files in
[`sprites/`](sprites/)): 4 columns × 8 rows of 192×192 frames, rows = idle, walk, run, sit,
sleep, jump, play, stretch, sprites facing right. The app measures each sheet itself (feet
line, pixel-art or painted) so the cat stands on the taskbar and pixel art stays crisp.

## For the developer

```bash
npm install
npm start           # run it
npm run dist:win    # build Windows installers into dist/ (on Windows)
npm run dist:mac    # build the Mac .dmg (on a Mac)
npm run test:e2e    # end-to-end tests through the real panels (Windows)
```

The end-to-end tests launch the real app with a temporary data folder, click and type in the
actual panels, restart the app, and use a local stand-in for Spotify. Nothing is really opened
and your own data is never touched. Screenshots land in `tests/output/`.

### Publishing a new version for everyone (GitHub Actions)
The workflow in [`.github/workflows/build.yml`](.github/workflows/build.yml) builds both the
Windows and Mac versions on GitHub's machines (a Mac can't be built on Windows).

1. Bump `"version"` in `package.json`, commit, and push.
2. Tag it and push the tag:
   ```bash
   git tag v1.0.1
   git push origin v1.0.1
   ```
3. After ~10 minutes the **Releases** page has the Windows and Mac files. Share that link.

To test a build without publishing, open the **Actions** tab → *Build Tabby* → **Run workflow**,
then download the files from the finished run.

### Code map
- `src/cat.js`: the cat's brain and body (state machine, physics, personality in `chooseNextActivity`)
- `src/main.js`: overlay windows (one per monitor), click-through, tray/menu, settings, coats
- `src/renderer/`: draws the cat on each overlay's canvas
- `src/sprites.js`: loads and measures sprite sheets
- `src/assistant.js`: reminders, deadlines, workspaces, sessions, notes, focus timer (rules)
- `src/store.js`: local JSON storage (`data.json` in the app's data folder, saved atomically)
- `src/media.js`: reads/controls the Spotify app with no login (Windows media controls / macOS AppleScript)
- `src/spotify.js`: optional Spotify Web API (PKCE sign-in, encrypted tokens) for playlist auto-play
- `src/notify.js`: Windows toasts with Open / Snooze / Done buttons
- `src/panels.js` + `src/panel/`: the small panels next to the cat
- `src/shared/time.js`: UK date/time formatting and parsing
