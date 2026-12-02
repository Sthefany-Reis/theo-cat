'use strict';
// "What's playing in Spotify" without any login or developer setup.
//
// Windows: reads Spotify from the Windows media controls (the same system that powers the
// volume-key media pop-up) and sends play/pause/next/previous to it, like the keyboard media keys
// (so Spotify Free and Premium both work, with no Web API). It looks at the Spotify app first, then
// at a browser (Chrome, Edge, Firefox, …) for the Spotify website: Windows only says which browser
// is playing, not which site, so while the app isn't playing, music from a browser is shown.
// One small PowerShell helper stays open while it's being used, then exits after a minute idle.

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const IDLE_MS = 60000;
const TIMEOUT_MS = 8000;

// PowerShell side of the bridge: one request per line ("<id> <command>"), one JSON reply per line.
const BRIDGE_PS1 = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation${'`'}1' })[0]
function Await($op, [Type]$t) { $task = $asTask.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(5000) | Out-Null; $task.Result }
$null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

$browsers = @{ 'chrome' = 'Chrome'; 'msedge' = 'Edge'; 'firefox' = 'Firefox'; 'opera' = 'Opera'; 'brave' = 'Brave'; 'vivaldi' = 'Vivaldi' }
function Get-Browser($s) { foreach ($k in $browsers.Keys) { if ($s.SourceAppUserModelId -match $k) { return $browsers[$k] } }; return $null }
# The Spotify app first, then a browser (the Spotify website); whichever is playing wins.
function Get-SpotifySession {
  $all = @($mgr.GetSessions())
  $app = @($all | Where-Object { $_.SourceAppUserModelId -match 'Spotify' })
  $web = @($all | Where-Object { Get-Browser $_ })
  $cands = @($app + $web | Where-Object { $_ })
  $playing = $cands | Where-Object { $_.GetPlaybackInfo().PlaybackStatus.ToString() -eq 'Playing' } | Select-Object -First 1
  if ($playing) { return $playing }
  return $cands | Select-Object -First 1
}

function Get-State {
  $s = Get-SpotifySession
  $running = [bool](Get-Process -Name Spotify -ErrorAction SilentlyContinue)
  if (-not $s) { return @{ ok = $true; running = $running; active = $false } }
  $browser = Get-Browser $s
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $info = $s.GetPlaybackInfo()
  # the titles of the browser's windows (each shows its open tab): Theo matches the song to one of
  # them to tell which site is playing (YouTube, Spotify…). They never leave this computer.
  $wins = @()
  if ($browser) {
    $wins = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -and $browsers.ContainsKey($_.ProcessName.ToLower()) } | ForEach-Object { [string]$_.MainWindowTitle })
  }
  return @{
    windows = $wins
    ok = $true; running = $true; active = [bool]$p.Title
    source = $(if ($browser) { 'browser' } else { 'app' }); browser = [string]$browser
    playing = ($info.PlaybackStatus.ToString() -eq 'Playing')
    title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    canNext = [bool]$info.Controls.IsNextEnabled; canPrev = [bool]$info.Controls.IsPreviousEnabled
    canToggle = [bool]$info.Controls.IsPlayPauseToggleEnabled
  }
}

function Invoke-Control([string]$cmd) {
  $s = Get-SpotifySession
  if (-not $s) { return @{ ok = $false; code = 'not-running'; message = 'Spotify isn''t playing on this computer (app or website).' } }
  $op = switch ($cmd) {
    'toggle'   { $s.TryTogglePlayPauseAsync() }
    'play'     { $s.TryPlayAsync() }
    'pause'    { $s.TryPauseAsync() }
    'next'     { $s.TrySkipNextAsync() }
    'previous' { $s.TrySkipPreviousAsync() }
    default    { $null }
  }
  if ($null -eq $op) { return @{ ok = $false; code = 'error'; message = 'Unknown control.' } }
  $r = Await $op ([bool])
  if ($r) { return @{ ok = $true } }
  return @{ ok = $false; code = 'refused'; message = 'Spotify didn''t accept that right now. Try it in Spotify itself.' }
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $parts = $line.Split(' ', 2)
  try { $res = if ($parts[1] -eq 'state') { Get-State } else { Invoke-Control $parts[1] } }
  catch { $res = @{ ok = $false; code = 'error'; message = $_.Exception.Message } }
  $res.id = [int]$parts[0]
  [Console]::Out.WriteLine(($res | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}
`;

// Which website is playing in a browser? Windows only says which browser, but each browser window's
// title shows its tab ("Never Gonna Give You Up - YouTube - Google Chrome"; Spotify's player shows
// "Song • Artist"). If a window's title has the song in it, its title says the site. A song in a
// background tab can't be matched: then the site is unknown.
const SITES = [[/YouTube Music/i, 'YouTube Music'], [/YouTube/i, 'YouTube'], [/Spotify| • /i, 'Spotify'],
  [/SoundCloud/i, 'SoundCloud'], [/Apple Music/i, 'Apple Music'], [/Deezer/i, 'Deezer'], [/Tidal/i, 'Tidal'],
  [/Amazon Music/i, 'Amazon Music'], [/Twitch/i, 'Twitch'], [/Netflix/i, 'Netflix'], [/BBC Sounds/i, 'BBC Sounds']];
function siteFor(st) {
  if (!st || st.source !== 'browser' || !st.title) return '';
  const song = String(st.title).toLowerCase();
  for (const w of Array.isArray(st.windows) ? st.windows : []) {
    if (!String(w).toLowerCase().includes(song)) continue;
    const hit = SITES.find(([re]) => re.test(w));
    if (hit) return hit[1];
  }
  return '';
}

class WindowsMedia {
  constructor({ dir, log }) {
    this.dir = dir;
    this.log = log || (() => {});
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.idle = null;
    // If PowerShell can't run (blocked by security software, say), don't start it again every few
    // seconds: wait longer after each failure (15 s, 30 s, 1 min… up to 10 min).
    this.failures = 0;
    this.retryAt = 0;
    this.stopping = false;
  }

  start() {
    if (this.proc) return;
    const script = path.join(this.dir, 'media-bridge.ps1');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(script, '﻿' + BRIDGE_PS1); // BOM: Windows PowerShell reads the file as UTF-8
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    readline.createInterface({ input: proc.stdout }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line.trim().replace(/^﻿/, '')); } catch (e) { return; }
      this.failures = 0;                    // it answered: all is well
      const p = this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); clearTimeout(p.timer); delete msg.id; p.resolve(msg); }
    });
    let err = '';
    proc.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    const fail = why => {
      if (this.stopping) return;
      this.failures++;
      this.retryAt = Date.now() + Math.min(10 * 60000, 15000 * 2 ** (this.failures - 1));
      if (this.failures <= 3) this.log('media-bridge', why);   // a few lines, not one every 3 s for ever
    };
    const giveUp = () => {
      if (this.proc === proc) this.proc = null;
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code: 'unavailable', message: 'Couldn’t read the Windows media controls.' }); this.pending.delete(id); }
    };
    if (proc.stdin) proc.stdin.on('error', () => {});   // it's gone: the 'exit' or 'error' below says so
    proc.on('error', e => { fail(`couldn’t start PowerShell: ${e.message}`); giveUp(); });
    proc.on('exit', code => {
      if (code) fail(`exited ${code}: ${err.trim().slice(0, 500)}`);
      if (this.proc === proc) this.proc = null;
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code: 'unavailable', message: 'Couldn’t read the Windows media controls.' }); this.pending.delete(id); }
    });
  }

  request(cmd) {
    if (!this.proc && Date.now() < this.retryAt) {
      return Promise.resolve({ ok: false, code: 'unavailable', message: 'Couldn’t read the Windows media controls.' });
    }
    this.stopping = false;
    this.start();
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), IDLE_MS);
    const id = ++this.seq;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve({ ok: false, code: 'timeout', message: 'Windows took too long to answer.' }); }, TIMEOUT_MS);
      this.pending.set(id, { resolve, timer });
      try { this.proc.stdin.write(`${id} ${cmd}\n`); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); resolve({ ok: false, code: 'unavailable', message: e.message }); }
    });
  }

  async state() {
    const st = await this.request('state');
    if (st && st.ok) { st.site = siteFor(st); delete st.windows; }   // the window titles stay here
    return st;
  }
  control(action) { return this.request(action); }
  stop() { clearTimeout(this.idle); if (this.proc) { this.stopping = true; try { this.proc.stdin.end(); this.proc.kill(); } catch (e) { /* already gone */ } this.proc = null; } }
}

// Test double: the end-to-end tests drive this instead of the real Spotify app.
class FakeMedia {
  constructor() {
    this.fake = { running: true, active: true, playing: false, title: 'La Bachata', artist: 'Manuel Turizo', album: '2000', canNext: true, canPrev: true, canToggle: true, source: 'app', browser: '', site: '' };
    this.calls = [];
  }
  async state() { return Object.assign({ ok: true }, this.fake); }
  async control(action) {
    this.calls.push(action);
    if (!this.fake.running) return { ok: false, code: 'not-running', message: 'Spotify isn’t playing on this computer (app or website).' };
    if (action === 'toggle') this.fake.playing = !this.fake.playing;
    if (action === 'next') this.fake.title = 'Next Song';
    return { ok: true };
  }
  stop() {}
}

class UnsupportedMedia {
  async state() { return { ok: false, code: 'unsupported', message: 'Reading the Spotify app isn’t supported on this system.' }; }
  async control() { return this.state(); }
  stop() {}
}

function createMedia({ dir, log, fake }) {
  if (fake) return new FakeMedia();
  if (process.platform === 'win32') return new WindowsMedia({ dir, log });
  return new UnsupportedMedia(); // Theo is Windows-only
}

// A shareable line + link for the current song. Windows doesn't expose the track's Spotify link,
// so it falls back to a Spotify search link for "title artist" (opens the same song for friends).
function shareText(np) {
  if (!np || !np.active || !np.title) return null;
  const who = np.artist ? `${np.title} — ${np.artist}` : np.title;
  let link = null;
  const m = /^spotify:track:([A-Za-z0-9]{22})$/.exec(np.uri || '');
  if (m) link = `https://open.spotify.com/track/${m[1]}`;
  else if (np.url) link = np.url;
  else link = 'https://open.spotify.com/search/' + encodeURIComponent(`${np.title} ${np.artist || ''}`.trim());
  return { text: `\u{1F3B5} Listening to ${who} on Spotify\n${link}`, link };
}

module.exports = { createMedia, shareText, WindowsMedia, siteFor };
