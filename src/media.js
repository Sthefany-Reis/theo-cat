'use strict';
// "What's playing in Spotify" without any login or developer setup.
//
// Windows: reads the Spotify app's session from the Windows media controls (the same system that
// powers the volume-key media pop-up) and sends play/pause/next/previous to it. Works with Spotify
// Free and Premium, because it acts like the keyboard media keys, not like Spotify's Web API.
// One small PowerShell helper stays open while it's being used, then exits after a minute idle.
//
// macOS: asks the Spotify app through AppleScript (macOS asks the user once to allow this).

const { spawn, execFile } = require('child_process');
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

function Get-SpotifySession { $mgr.GetSessions() | Where-Object { $_.SourceAppUserModelId -match 'Spotify' } | Select-Object -First 1 }

function Get-State {
  $s = Get-SpotifySession
  $running = [bool](Get-Process -Name Spotify -ErrorAction SilentlyContinue)
  if (-not $s) { return @{ ok = $true; running = $running; active = $false } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $info = $s.GetPlaybackInfo()
  return @{
    ok = $true; running = $true; active = [bool]$p.Title
    playing = ($info.PlaybackStatus.ToString() -eq 'Playing')
    title = [string]$p.Title; artist = [string]$p.Artist; album = [string]$p.AlbumTitle
    canNext = [bool]$info.Controls.IsNextEnabled; canPrev = [bool]$info.Controls.IsPreviousEnabled
    canToggle = [bool]$info.Controls.IsPlayPauseToggleEnabled
  }
}

function Invoke-Control([string]$cmd) {
  $s = Get-SpotifySession
  if (-not $s) { return @{ ok = $false; code = 'not-running'; message = 'Spotify isn''t open on this computer.' } }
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
  return @{ ok = $false; code = 'refused'; message = 'Spotify didn''t accept that right now. Try it in the Spotify app.' }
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

class WindowsMedia {
  constructor({ dir, log }) {
    this.dir = dir;
    this.log = log || (() => {});
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.idle = null;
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
      const p = this.pending.get(msg.id);
      if (p) { this.pending.delete(msg.id); clearTimeout(p.timer); delete msg.id; p.resolve(msg); }
    });
    let err = '';
    proc.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    proc.on('exit', code => {
      if (code) this.log('media-bridge', `exited ${code}: ${err.trim().slice(0, 500)}`);
      if (this.proc === proc) this.proc = null;
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code: 'unavailable', message: 'Couldn’t read the Windows media controls.' }); this.pending.delete(id); }
    });
  }

  request(cmd) {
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

  state() { return this.request('state'); }
  control(action) { return this.request(action); }
  stop() { clearTimeout(this.idle); if (this.proc) { try { this.proc.stdin.end(); this.proc.kill(); } catch (e) { /* already gone */ } this.proc = null; } }
}

class MacMedia {
  constructor({ log }) { this.log = log || (() => {}); }
  osa(script) {
    return new Promise(resolve => execFile('osascript', ['-e', script], { timeout: TIMEOUT_MS }, (err, out) => resolve(err ? { err } : { out: String(out).trim() })));
  }
  async state() {
    const r = await this.osa('if application "Spotify" is running then\n tell application "Spotify"\n  set s to player state as string\n  if s is "stopped" then return "stopped"\n  return s & linefeed & (name of current track) & linefeed & (artist of current track) & linefeed & (album of current track) & linefeed & (spotify url of current track)\n end tell\nelse\n return "not-running"\nend if');
    if (r.err) return { ok: false, code: 'unavailable', message: /not allowed|-1743/i.test(String(r.err)) ? 'Allow Tabby to control Spotify in System Settings → Privacy & Security → Automation.' : 'Couldn’t ask Spotify what’s playing.' };
    if (r.out === 'not-running') return { ok: true, running: false, active: false };
    if (r.out === 'stopped') return { ok: true, running: true, active: false };
    const [s, title, artist, album, uri] = r.out.split('\n');
    return { ok: true, running: true, active: !!title, playing: s === 'playing', title, artist, album, uri, canNext: true, canPrev: true, canToggle: true };
  }
  async control(action) {
    const cmd = { toggle: 'playpause', play: 'play', pause: 'pause', next: 'next track', previous: 'previous track' }[action];
    if (!cmd) return { ok: false, code: 'error', message: 'Unknown control.' };
    const r = await this.osa(`if application "Spotify" is running then tell application "Spotify" to ${cmd}`);
    return r.err ? { ok: false, code: 'refused', message: 'Spotify didn’t accept that right now. Try it in the Spotify app.' } : { ok: true };
  }
  stop() {}
}

// Test double: the end-to-end tests drive this instead of the real Spotify app.
class FakeMedia {
  constructor() {
    this.fake = { running: true, active: true, playing: false, title: 'La Bachata', artist: 'Manuel Turizo', album: '2000', canNext: true, canPrev: true, canToggle: true };
    this.calls = [];
  }
  async state() { return Object.assign({ ok: true }, this.fake); }
  async control(action) {
    this.calls.push(action);
    if (!this.fake.running) return { ok: false, code: 'not-running', message: 'Spotify isn’t open on this computer.' };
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
  if (process.platform === 'darwin') return new MacMedia({ log });
  return new UnsupportedMedia();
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

module.exports = { createMedia, shareText };
