'use strict';
// The app used to be called "Tabby", so its data lived in %APPDATA%\Tabby. Now it's "Theo"
// (%APPDATA%\Theo). On the first start as Theo, copy over what matters so nothing is lost:
// settings, saved data, recent questions, added coats, and the Claude sign-in for Theo's window
// (that needs "Local State" too, which holds the key Windows uses to protect the cookies).
// The old folder is left as it is.
const fs = require('fs');
const path = require('path');

const KEEP = ['settings.json', 'data.json', 'ask-recent.json', 'coats', 'Local State', path.join('Partitions', 'claude')];

// Older coat names: the two built-in pictures were renamed with the app.
const COAT_RENAMES = { 'Classic-Tabby.json': 'Classic-Theo.json', 'Tabby-Clear.json': 'Theo-Clear.json' };

/** Copies the old app folder's useful contents into the new one; returns what was copied. */
function migrateUserData(oldDir, newDir) {
  if (!oldDir || !newDir || oldDir === newDir) return [];
  if (!fs.existsSync(oldDir) || fs.existsSync(path.join(newDir, 'settings.json'))) return [];
  const copied = [];
  for (const item of KEEP) {
    const from = path.join(oldDir, item), to = path.join(newDir, item);
    if (!fs.existsSync(from) || fs.existsSync(to)) continue;
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.cpSync(from, to, { recursive: true });
      copied.push(item);
    } catch (e) { /* a file in use or unreadable: skip it, the rest still helps */ }
  }
  return copied;
}

module.exports = { migrateUserData, COAT_RENAMES };
