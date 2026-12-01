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
```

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
