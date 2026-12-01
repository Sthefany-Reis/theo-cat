'use strict';
// Local JSON storage for reminders, deadlines, workspaces, notes and study sessions.
// Writes go to a temp file first and are then renamed, so a crash mid-save never corrupts data.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EMPTY = () => ({
  version: 1,
  reminders: [],   // {id, title, due, link, status:'pending'|'done', snoozedUntil, alertedFor, deadlineId, createdAt, doneAt}
  deadlines: [],   // {id, title, kind:'module'|'placement', group, due, nextAction, link, done, doneAt, reminderId, createdAt}
  workspaces: [],  // {id, name, items:[{type:'app'|'file'|'folder'|'url', target, label}], spotify:{url, autoplay}, createdAt}
  notes: [],       // {id, text, tag, workspaceId, createdAt}
  handovers: {},   // workspaceId -> {text, at}
  sessions: [],    // {id, workspaceId, startedAt, endedAt, focusMinutes}
  focusLog: [],    // {at, minutes}
});

class Store {
  constructor(file) {
    this.file = file;
    this.data = EMPTY();
    this.timer = null;
    this.listeners = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = Object.assign(EMPTY(), raw);
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // unreadable file: keep a copy instead of silently overwriting the user's data
        try { fs.copyFileSync(file, file + '.broken-' + Date.now()); } catch (_) { /* ignore */ }
      }
    }
  }

  static id() { return crypto.randomUUID(); }

  onChange(fn) { this.listeners.push(fn); }

  changed() {
    for (const fn of this.listeners) { try { fn(); } catch (e) { console.error(e); } }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.saveNow(), 150);
  }

  saveNow() {
    clearTimeout(this.timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
