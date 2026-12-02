'use strict';
// The user's own free Gemini API key (from Google AI Studio). Nothing is bundled with the app.
// Stored encrypted with the operating system's protection through Electron's safeStorage
// (Windows DPAPI, tied to your Windows login). Never written in plain text.

const fs = require('fs');
const { safeStorage } = require('electron');

class KeyStore {
  constructor(file) {
    this.file = file;
    this.key = null;
  }

  get hasKey() { return !!this.key; }

  async load() {
    this.key = null;
    try {
      if (!fs.existsSync(this.file)) return;
      const enc = Buffer.from(fs.readFileSync(this.file, 'utf8'), 'base64');
      const { result } = await safeStorage.decryptStringAsync(enc);
      this.key = result || null;
    } catch (e) {
      this.key = null; // unreadable (e.g. copied from another computer): ask for the key again
    }
  }

  async save(key) {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      throw new Error('This computer can’t store the key securely, so it wasn’t saved.');
    }
    const enc = await safeStorage.encryptStringAsync(key);
    fs.writeFileSync(this.file, enc.toString('base64'));
    this.key = key;
  }

  clear() {
    this.key = null;
    try { fs.unlinkSync(this.file); } catch (e) { /* already gone */ }
  }
}

module.exports = { KeyStore };
