'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { migrateUserData, COAT_RENAMES } = require('../../src/migrate');

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'theo-mig-')); }

test('the first start as Theo copies settings and coats from Tabby (not caches or website sign-ins)', () => {
  const root = tmp(), oldDir = path.join(root, 'Tabby'), newDir = path.join(root, 'Theo');
  fs.mkdirSync(path.join(oldDir, 'coats'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'Partitions', 'claude'), { recursive: true });
  fs.writeFileSync(path.join(oldDir, 'settings.json'), '{"coat":"Classic-Tabby.json"}');
  fs.writeFileSync(path.join(oldDir, 'ask-recent.json'), '["hi"]');
  fs.writeFileSync(path.join(oldDir, 'Local State'), '{}');
  fs.writeFileSync(path.join(oldDir, 'coats', 'Ginger.json'), '{}');
  fs.writeFileSync(path.join(oldDir, 'Partitions', 'claude', 'Cookies'), 'x');
  fs.mkdirSync(path.join(oldDir, 'Cache'));                       // caches are not copied
  const copied = migrateUserData(oldDir, newDir);
  assert.ok(copied.includes('settings.json') && copied.includes('coats') && copied.includes('ask-recent.json'));
  assert.ok(!fs.existsSync(path.join(newDir, 'Partitions')), 'old website sign-ins are not copied');
  assert.ok(fs.existsSync(path.join(newDir, 'coats', 'Ginger.json')));
  assert.ok(!fs.existsSync(path.join(newDir, 'Cache')));
  assert.ok(fs.existsSync(path.join(oldDir, 'settings.json')), 'the old folder is left alone');
});

test('nothing is copied once Theo has its own settings, or when there is no old folder', () => {
  const root = tmp(), oldDir = path.join(root, 'Tabby'), newDir = path.join(root, 'Theo');
  fs.mkdirSync(oldDir); fs.mkdirSync(newDir);
  fs.writeFileSync(path.join(oldDir, 'settings.json'), '{"size":"Large"}');
  fs.writeFileSync(path.join(newDir, 'settings.json'), '{"size":"Small"}');
  assert.deepStrictEqual(migrateUserData(oldDir, newDir), []);
  assert.strictEqual(fs.readFileSync(path.join(newDir, 'settings.json'), 'utf8'), '{"size":"Small"}');
  assert.deepStrictEqual(migrateUserData(path.join(root, 'missing'), path.join(root, 'other')), []);
});

test('the old coat names map to the renamed built-in coats', () => {
  assert.strictEqual(COAT_RENAMES['Classic-Tabby.json'], 'Classic-Theo.json');
  assert.strictEqual(COAT_RENAMES['Tabby-Clear.json'], 'Theo-Clear.json');
  for (const f of Object.values(COAT_RENAMES)) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'sprites', f)), f);
});
