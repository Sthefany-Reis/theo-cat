'use strict';
// Study & placement assistant: reminders, deadlines, workspaces, study sessions, notes, focus timer.
// All data lives in the local Store; this module holds the rules. UI lives in the panels.

const path = require('path');
const T = require('./shared/time');
const { Store } = require('./store');
const { parseSpotifyLink } = require('./spotify');

const SNOOZE_DEFAULT_MIN = 10;

class Assistant {
  /**
   * @param {object} o
   * @param {Store} o.store
   * @param {object} o.spotify      Spotify instance
   * @param {() => object} o.settings
   * @param {(link) => Promise<{ok, message}>} o.openLink
   * @param {(r, opts) => void} o.toast        show an OS notification for a reminder
   * @param {(text) => void} o.simpleToast
   * @param {(event, payload) => void} o.emit  UI hooks: 'alert', 'launched', 'focus', 'handover'
   */
  constructor(o) {
    Object.assign(this, o);
    this.focus = null; // {phase:'focus'|'break', startedAt, endsAt, minutes}
    this.focusTimer = null;
  }

  get d() { return this.store.data; }

  // ------------------------------------------------------------------ reminders
  fireTime(r) { return r.snoozedUntil || r.due; }

  saveReminder(p) {
    const title = String(p.title || '').trim();
    if (!title) throw new Error('Give the reminder a title.');
    if (typeof p.due !== 'number' || !isFinite(p.due)) throw new Error('Choose a valid date and time.');
    const link = cleanLink(p.link);
    let r = p.id && this.d.reminders.find(x => x.id === p.id);
    if (r) {
      const timeChanged = r.due !== p.due;
      Object.assign(r, { title, due: p.due, link });
      if (timeChanged) Object.assign(r, { snoozedUntil: null, alertedFor: null, alerting: false, missed: false, status: 'pending' });
    } else {
      r = { id: Store.id(), title, due: p.due, link, status: 'pending', snoozedUntil: null, alertedFor: null,
            alerting: false, missed: false, deadlineId: p.deadlineId || null, createdAt: T.now() };
      this.d.reminders.push(r);
    }
    if (r.deadlineId) {
      const dl = this.d.deadlines.find(x => x.id === r.deadlineId);
      if (dl) dl.reminderId = r.id;
    }
    this.store.changed();
    this.checkReminders();
    return r;
  }

  deleteReminder(id) {
    this.d.reminders = this.d.reminders.filter(r => r.id !== id);
    for (const dl of this.d.deadlines) if (dl.reminderId === id) dl.reminderId = null;
    this.store.changed();
  }

  async reminderAction(id, action, arg) {
    const r = this.d.reminders.find(x => x.id === id);
    if (!r) return { ok: false, message: 'That reminder no longer exists.' };
    if (action === 'open') {
      if (!r.link) return { ok: false, message: 'This reminder has no link.' };
      return this.openLink(r.link);
    }
    if (action === 'snooze') {
      let until;
      if (arg === 'tomorrow') until = T.atLocal(T.now(), 1, 9, 0);
      else until = T.now() + (Number(arg) || SNOOZE_DEFAULT_MIN) * 60000;
      Object.assign(r, { snoozedUntil: until, alerting: false, missed: false, status: 'pending' });
      this.store.changed();
      return { ok: true, message: `Snoozed until ${T.fmtFull(until)}` };
    }
    if (action === 'done') {
      Object.assign(r, { status: 'done', alerting: false, missed: false, doneAt: T.now() });
      this.store.changed();
      return { ok: true, message: 'Marked as done' };
    }
    if (action === 'show') { this.emit('alert', {}); return { ok: true }; }
    return { ok: false, message: 'Unknown action.' };
  }

  // Fire reminders whose time has come (each fire time alerts once).
  checkReminders() {
    const now = T.now();
    const fired = [];
    for (const r of this.d.reminders) {
      if (r.status !== 'pending') continue;
      const at = this.fireTime(r);
      if (at <= now && r.alertedFor !== at) {
        Object.assign(r, { alertedFor: at, alerting: true });
        fired.push(r);
      }
    }
    if (fired.length) {
      this.store.changed();
      for (const r of fired) this.toast(r);
      this.emit('alert', { fired: fired.map(r => r.id) });
    }
  }

  // At launch: reminders that came due while the app was closed are shown once, as "missed".
  collectMissed(launchedAt) {
    const missed = [];
    for (const r of this.d.reminders) {
      if (r.status !== 'pending') continue;
      const at = this.fireTime(r);
      if (at < launchedAt && r.alertedFor !== at) {
        Object.assign(r, { alertedFor: at, alerting: true, missed: true });
        missed.push(r);
      }
    }
    if (missed.length) { this.store.changed(); this.emit('alert', { missed: missed.map(r => r.id) }); }
    return missed;
  }

  // ------------------------------------------------------------------ deadlines
  saveDeadline(p) {
    const title = String(p.title || '').trim();
    if (!title) throw new Error('Give the deadline a title.');
    if (typeof p.due !== 'number' || !isFinite(p.due)) throw new Error('Choose a valid due date and time.');
    const fields = {
      title, due: p.due,
      kind: p.kind === 'placement' ? 'placement' : 'module',
      group: String(p.group || '').trim(),
      nextAction: String(p.nextAction || '').trim(),
      link: cleanLink(p.link),
    };
    let dl = p.id && this.d.deadlines.find(x => x.id === p.id);
    if (dl) Object.assign(dl, fields);
    else { dl = Object.assign({ id: Store.id(), done: false, doneAt: null, reminderId: null, createdAt: T.now() }, fields); this.d.deadlines.push(dl); }
    this.store.changed();
    return dl;
  }

  completeDeadline(id, done = true) {
    const dl = this.d.deadlines.find(x => x.id === id);
    if (!dl) return;
    dl.done = !!done;
    dl.doneAt = done ? T.now() : null;
    this.store.changed();
  }

  deleteDeadline(id) {
    this.d.deadlines = this.d.deadlines.filter(x => x.id !== id);
    this.store.changed();
  }

  // Suggested reminder for a deadline: the day before at 09:00, or in 30 minutes if that's past.
  reminderPrefillForDeadline(id) {
    const dl = this.d.deadlines.find(x => x.id === id);
    if (!dl) return null;
    let due = T.atLocal(dl.due, -1, 9, 0);
    if (due <= T.now()) due = Math.ceil((T.now() + 30 * 60000) / 60000) * 60000;
    return {
      title: dl.nextAction ? `${dl.title} — ${dl.nextAction}` : dl.title,
      due, link: dl.link, deadlineId: dl.id, deadlineTitle: dl.title,
    };
  }

  // ------------------------------------------------------------------ workspaces + sessions
  saveWorkspace(p) {
    const name = String(p.name || '').trim();
    if (!name) throw new Error('Give the workspace a name.');
    const items = [];
    for (const raw of p.items || []) {
      const it = cleanLink(raw);
      if (it) items.push(Object.assign(it, { label: String(raw.label || '').trim() || defaultLabel(it) }));
    }
    let spotify = null;
    if (p.spotify && String(p.spotify.url || '').trim()) {
      const parsed = parseSpotifyLink(p.spotify.url);
      if (!parsed) throw new Error('That doesn’t look like a Spotify link. Paste a link like https://open.spotify.com/playlist/…');
      spotify = { url: parsed.url, uri: parsed.uri, type: parsed.type, autoplay: !!p.spotify.autoplay };
    }
    let ws = p.id && this.d.workspaces.find(x => x.id === p.id);
    if (ws) Object.assign(ws, { name, items, spotify });
    else { ws = { id: Store.id(), name, items, spotify, createdAt: T.now() }; this.d.workspaces.push(ws); }
    this.store.changed();
    return ws;
  }

  deleteWorkspace(id) {
    this.d.workspaces = this.d.workspaces.filter(x => x.id !== id);
    delete this.d.handovers[id];
    if (this.d.activeSession && this.d.activeSession.workspaceId === id) this.d.activeSession = null;
    this.store.changed();
  }

  async launchWorkspace(id) {
    const ws = this.d.workspaces.find(x => x.id === id);
    if (!ws) throw new Error('That workspace no longer exists.');
    const results = [];
    for (const it of ws.items) {
      const r = await this.openLink(it);
      results.push({ label: it.label || defaultLabel(it), type: it.type, ok: r.ok, message: r.message || '' });
    }
    const music = await this.startWorkspaceMusic(ws);

    // a new study session starts; an unfinished one for another workspace is closed quietly
    if (this.d.activeSession && this.d.activeSession.workspaceId !== ws.id) this.endSession(null);
    if (!this.d.activeSession) {
      this.d.activeSession = { id: Store.id(), workspaceId: ws.id, startedAt: T.now(), focusMinutes: 0 };
    }
    const handover = this.d.handovers[ws.id] || null;
    this.store.changed();
    const summary = { workspaceId: ws.id, name: ws.name, results, music, handover };
    this.emit('launched', summary);
    return summary;
  }

  async startWorkspaceMusic(ws) {
    if (!ws.spotify) return null;
    const s = ws.spotify;
    if (!s.autoplay) return { ok: true, state: 'ready', message: 'Playlist ready — press Play when you want it.', url: s.url, uri: s.uri };
    if (this.spotify.connected) {
      const r = await this.spotify.playContext(s.uri);
      if (r.ok) return { ok: true, state: 'playing', message: 'Playing your playlist in Spotify.', url: s.url, uri: s.uri };
      return { ok: false, state: 'failed', code: r.code, message: r.message, url: s.url, uri: s.uri };
    }
    // not connected: hand the playlist to the Spotify app (the user presses play there)
    const o = await this.openLink({ type: 'url', target: s.url, spotifyUri: s.uri });
    return { ok: o.ok, state: 'opened', message: o.ok ? 'Opened the playlist in Spotify — press Play there.' : o.message, url: s.url, uri: s.uri };
  }

  get activeSession() {
    const s = this.d.activeSession;
    if (!s) return null;
    const ws = this.d.workspaces.find(x => x.id === s.workspaceId);
    return ws ? Object.assign({ name: ws.name }, s) : null;
  }

  // Finish the session; text (optional) becomes the "Next time, start here" note for the workspace.
  endSession(text) {
    const s = this.d.activeSession;
    if (!s) return null;
    s.endedAt = T.now();
    this.d.sessions.push(s);
    this.d.activeSession = null;
    const t = String(text || '').trim();
    if (t) this.d.handovers[s.workspaceId] = { text: t, at: T.now() };
    this.store.changed();
    return s;
  }

  // ------------------------------------------------------------------ notes
  saveNote(p) {
    const text = String(p.text || '').trim();
    if (!text) throw new Error('The note is empty.');
    const n = { id: Store.id(), text, tag: String(p.tag || '').trim(), workspaceId: (this.d.activeSession && this.d.activeSession.workspaceId) || null, createdAt: T.now() };
    this.d.notes.push(n);
    this.store.changed();
    return n;
  }

  deleteNote(id) { this.d.notes = this.d.notes.filter(n => n.id !== id); this.store.changed(); }

  notesMarkdown(filter) {
    const notes = this.d.notes.filter(n => !filter || n.tag === filter).sort((a, b) => a.createdAt - b.createdAt);
    const lines = ['# Tabby notes', '', `Exported ${T.fmtFull(T.now())}`, ''];
    let day = '';
    for (const n of notes) {
      const d = T.fmtDate(n.createdAt);
      if (d !== day) { lines.push('', `## ${d}`, ''); day = d; }
      lines.push(`- ${T.fmtTime(n.createdAt)}${n.tag ? ` **[${n.tag}]**` : ''} ${n.text}`);
    }
    return lines.join('\n') + '\n';
  }

  // Tags offered in the note box: modules/companies from deadlines + workspace names.
  tagOptions() {
    const set = new Set();
    for (const dl of this.d.deadlines) if (dl.group) set.add(dl.group);
    for (const ws of this.d.workspaces) set.add(ws.name);
    for (const n of this.d.notes.slice(-50)) if (n.tag) set.add(n.tag);
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  // ------------------------------------------------------------------ focus timer (Pomodoro)
  startFocus(minutes, phase = 'focus') {
    clearTimeout(this.focusTimer);
    const m = Math.max(1, Math.min(180, Number(minutes) || 25));
    this.focus = { phase, minutes: m, startedAt: T.now(), endsAt: T.now() + m * 60000 };
    this.scheduleFocusEnd();
    this.emit('focus', this.focus);
  }

  scheduleFocusEnd() {
    clearTimeout(this.focusTimer);
    if (!this.focus) return;
    this.focusTimer = setTimeout(() => this.checkFocus(), Math.max(0, Math.min(this.focus.endsAt - T.now(), 60000)));
  }

  checkFocus() {
    const f = this.focus;
    if (!f) return;
    if (T.now() < f.endsAt) { this.scheduleFocusEnd(); return; }
    if (f.phase === 'focus') {
      this.d.focusLog.push({ at: T.now(), minutes: f.minutes });
      if (this.d.activeSession) this.d.activeSession.focusMinutes = (this.d.activeSession.focusMinutes || 0) + f.minutes;
      this.store.changed();
      const brk = this.settings().breakMinutes || 5;
      this.simpleToast('Focus session done ✓', `Nice work. Take a ${brk}-minute break.`);
      this.startFocus(brk, 'break');
    } else {
      this.focus = null;
      this.simpleToast('Break over', 'Ready for another focus session?');
      this.emit('focus', { phase: 'ended' });
    }
  }

  stopFocus() { clearTimeout(this.focusTimer); this.focus = null; this.emit('focus', { phase: 'stopped' }); }

  focusMinutesToday() {
    return this.d.focusLog.filter(f => T.dayDiff(f.at) === 0).reduce((s, f) => s + f.minutes, 0);
  }

  // ------------------------------------------------------------------ snapshot for panels
  snapshot() {
    return {
      now: T.now(),
      clockOffset: T.getOffset(),
      reminders: this.d.reminders,
      deadlines: this.d.deadlines,
      workspaces: this.d.workspaces,
      notes: this.d.notes,
      handovers: this.d.handovers,
      activeSession: this.activeSession,
      focus: this.focus,
      focusToday: this.focusMinutesToday(),
      tags: this.tagOptions(),
    };
  }
}

// Normalises {type, target} links; returns null for empty ones. Types: url | file | folder | app.
function cleanLink(l) {
  if (!l || !String(l.target || '').trim()) return null;
  const target = String(l.target).trim();
  let type = ['url', 'file', 'folder', 'app'].includes(l.type) ? l.type : 'url';
  if (/^https?:\/\//i.test(target) || /^spotify:/i.test(target)) type = 'url';
  return { type, target };
}

function defaultLabel(it) {
  if (it.type === 'url') { try { return new URL(it.target).hostname.replace(/^www\./, ''); } catch (e) { return it.target; } }
  return path.basename(it.target) || it.target;
}

module.exports = { Assistant, cleanLink, defaultLabel };
