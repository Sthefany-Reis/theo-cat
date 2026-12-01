'use strict';
// Spotify: sign-in with Authorization Code + PKCE (no client secret in the app), encrypted token
// storage, and playback control through the Spotify Web API.
//
// Based on Spotify's developer docs (checked 01/12/2026):
//  - authorize: GET https://accounts.spotify.com/authorize (response_type=code, code_challenge_method=S256)
//  - token:     POST https://accounts.spotify.com/api/token (form-encoded, client_id + code_verifier, no secret)
//  - redirect URIs: "localhost" is not allowed; loopback must be the IP literal, e.g. http://127.0.0.1:PORT/...
//  - refresh may or may not return a new refresh token; refresh tokens last 6 months
//  - Start/Resume Playback "only works for users who have Spotify Premium"
//  - Development Mode apps: owner needs Premium, max 5 users, each added to the app's allowlist.

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const { safeStorage } = require('electron');

const PORT = 43821;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPES = ['user-read-currently-playing', 'user-read-playback-state', 'user-modify-playback-state'];
const TEST = process.env.TABBY_TEST === '1';
const ACCOUNTS = (TEST && process.env.TABBY_SPOTIFY_ACCOUNTS) || 'https://accounts.spotify.com';
const API = (TEST && process.env.TABBY_SPOTIFY_API) || 'https://api.spotify.com/v1';

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Accepts https://open.spotify.com/(intl-xx/)playlist/<id>?si=... or spotify:playlist:<id>
function parseSpotifyLink(s) {
  if (!s) return null;
  const str = String(s).trim();
  let m = /^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album|artist|track|episode|show)\/([A-Za-z0-9]{22})(?:[/?#].*)?$/i.exec(str);
  if (!m) m = /^spotify:(playlist|album|artist|track|episode|show):([A-Za-z0-9]{22})$/i.exec(str);
  if (!m) return null;
  const type = m[1].toLowerCase(), id = m[2];
  return { type, id, uri: `spotify:${type}:${id}`, url: `https://open.spotify.com/${type}/${id}` };
}

function friendly(status, body) {
  const reason = (body && body.error && (body.error.reason || '')) || '';
  const msg = (body && body.error && (body.error.message || '')) || '';
  if (status === 401) return { code: 'auth', message: 'Your Spotify sign-in has expired. Choose Settings → Connect Spotify again.' };
  if (status === 403) {
    if (/premium/i.test(reason + msg)) return { code: 'premium', message: 'Spotify only allows play/pause/skip control with a Premium account.' };
    return { code: 'forbidden', message: 'Spotify refused this control. Playback control needs Premium, and the account must be on the app’s user list in the Spotify dashboard.' };
  }
  if (status === 404) return { code: 'no-device', message: 'No active Spotify device. Open Spotify on this computer and play something, then try again.' };
  if (status === 429) return { code: 'rate', message: 'Spotify asked us to slow down. Try again in a minute.' };
  return { code: 'error', message: `Spotify returned an error (${status}${msg ? ': ' + msg : ''}).` };
}

class Spotify {
  constructor({ tokenFile, getClientId, openExternal, log }) {
    this.tokenFile = tokenFile;
    this.getClientId = getClientId;
    this.openExternal = openExternal;
    this.log = log || (() => {});
    this.tokens = null;
    this.pending = null; // in-progress sign-in
  }

  get connected() { return !!this.tokens; }

  async load() {
    try {
      if (!fs.existsSync(this.tokenFile)) return;
      const enc = Buffer.from(fs.readFileSync(this.tokenFile, 'utf8'), 'base64');
      const { result } = await safeStorage.decryptStringAsync(enc);
      this.tokens = JSON.parse(result);
    } catch (e) {
      this.log('spotify-load', e);
      this.tokens = null;
    }
  }

  async saveTokens(t) {
    this.tokens = t;
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Secure storage is not available on this computer, so Spotify tokens can’t be saved safely.');
    const enc = await safeStorage.encryptStringAsync(JSON.stringify(t));
    fs.writeFileSync(this.tokenFile, enc.toString('base64'));
  }

  async disconnect() {
    this.tokens = null;
    try { fs.unlinkSync(this.tokenFile); } catch (e) { if (e.code !== 'ENOENT') this.log('spotify-disconnect', e); }
  }

  // Full PKCE sign-in: opens the browser, waits for Spotify to redirect back to 127.0.0.1.
  connect() {
    if (this.pending) return this.pending;
    const clientId = (this.getClientId() || '').trim();
    if (!clientId) return Promise.reject(new Error('Add your Spotify Client ID in Settings first.'));

    const verifier = b64url(crypto.randomBytes(64)); // 86 chars, within the 43-128 allowed
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));

    this.pending = new Promise((resolve, reject) => {
      let done = false;
      const finish = (err, val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        setTimeout(() => server.close(), 500);
        this.pending = null;
        err ? reject(err) : resolve(val);
      };
      const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
        `<body style="font-family:system-ui;padding:40px;text-align:center"><h2>${title}</h2><p>${text}</p></body>`;

      const server = http.createServer(async (req, res) => {
        const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
        if (url.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
        const q = url.searchParams;
        if (q.get('state') !== state) {
          res.writeHead(400, { 'Content-Type': 'text/html' });
          res.end(page('Sign-in check failed', 'Please try Connect Spotify again from Tabby.'));
          finish(new Error('Sign-in check failed (state mismatch). Try again.'));
          return;
        }
        if (q.get('error')) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(page('Spotify not connected', 'You can close this tab.'));
          finish(new Error(q.get('error') === 'access_denied' ? 'Spotify access was not allowed.' : 'Spotify sign-in failed: ' + q.get('error')));
          return;
        }
        try {
          const r = await fetch(ACCOUNTS + '/api/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'authorization_code', code: q.get('code') || '',
              redirect_uri: REDIRECT_URI, client_id: clientId, code_verifier: verifier,
            }),
          });
          const body = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error('Spotify did not accept the sign-in (' + (body.error_description || body.error || r.status) + ').');
          await this.saveTokens({
            access_token: body.access_token, refresh_token: body.refresh_token,
            expiresAt: Date.now() + (body.expires_in || 3600) * 1000, scope: body.scope || '',
          });
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(page('Spotify connected ✓', 'You can close this tab and go back to Tabby.'));
          finish(null, true);
        } catch (e) {
          res.writeHead(500, { 'Content-Type': 'text/html' });
          res.end(page('Spotify not connected', e.message));
          finish(e);
        }
      });
      server.on('error', e => finish(new Error(e.code === 'EADDRINUSE'
        ? `Port ${PORT} is in use by another program, so Spotify can't send you back to Tabby. Close it and try again.`
        : e.message)));
      const timer = setTimeout(() => finish(new Error('Spotify sign-in timed out. Try again.')), 5 * 60 * 1000);

      server.listen(PORT, '127.0.0.1', () => {
        const auth = new URL(ACCOUNTS + '/authorize');
        auth.search = new URLSearchParams({
          client_id: clientId, response_type: 'code', redirect_uri: REDIRECT_URI,
          code_challenge_method: 'S256', code_challenge: challenge, state, scope: SCOPES.join(' '),
        }).toString();
        Promise.resolve(this.openExternal(auth.toString())).catch(e => finish(e));
      });
    });
    return this.pending;
  }

  async accessToken() {
    if (!this.tokens) return null;
    if (Date.now() < this.tokens.expiresAt - 60000) return this.tokens.access_token;
    const r = await fetch(ACCOUNTS + '/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.tokens.refresh_token, client_id: (this.getClientId() || '').trim() }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (body.error === 'invalid_grant') { await this.disconnect(); throw Object.assign(new Error('Your Spotify sign-in has expired. Connect again in Settings.'), { code: 'auth' }); }
      throw new Error('Could not refresh the Spotify sign-in (' + r.status + ').');
    }
    await this.saveTokens({
      access_token: body.access_token,
      refresh_token: body.refresh_token || this.tokens.refresh_token, // Spotify may not rotate it
      expiresAt: Date.now() + (body.expires_in || 3600) * 1000,
      scope: body.scope || this.tokens.scope,
    });
    return this.tokens.access_token;
  }

  // Returns {ok, status, data} or {ok:false, code, message} - never throws.
  async call(method, p, body, retried) {
    if (!this.tokens) return { ok: false, code: 'disconnected', message: 'Spotify isn’t connected. Connect it in Settings, or open the music in Spotify instead.' };
    let token;
    try { token = await this.accessToken(); }
    catch (e) { return { ok: false, code: e.code || (e.cause ? 'offline' : 'auth'), message: e.cause ? 'Can’t reach Spotify right now (offline?).' : e.message }; }
    let r;
    try {
      r = await fetch(API + p, {
        method,
        headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      return { ok: false, code: 'offline', message: 'Can’t reach Spotify right now (offline?).' };
    }
    if (r.status === 401 && !retried) { this.tokens.expiresAt = 0; return this.call(method, p, body, true); }
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (r.ok) return { ok: true, status: r.status, data };
    return Object.assign({ ok: false, status: r.status }, friendly(r.status, data));
  }

  async nowPlaying() {
    const r = await this.call('GET', '/me/player?additional_types=track,episode');
    if (!r.ok) return r;
    if (r.status === 204 || !r.data) return { ok: true, active: false };
    const it = r.data.item;
    const artists = it && (it.artists ? it.artists.map(a => a.name).join(', ') : (it.show && it.show.name)) || '';
    return {
      ok: true, active: true,
      playing: !!r.data.is_playing,
      title: it ? it.name : 'Nothing playing',
      artist: artists,
      url: it && it.external_urls ? it.external_urls.spotify : null,
      uri: it ? it.uri : null,
      device: r.data.device ? r.data.device.name : '',
      disallows: (r.data.actions && r.data.actions.disallows) || {},
    };
  }

  control(action) {
    switch (action) {
      case 'play': return this.call('PUT', '/me/player/play');
      case 'pause': return this.call('PUT', '/me/player/pause');
      case 'next': return this.call('POST', '/me/player/next');
      case 'previous': return this.call('POST', '/me/player/previous');
      default: return Promise.resolve({ ok: false, code: 'error', message: 'Unknown control.' });
    }
  }

  playContext(uri) { return this.call('PUT', '/me/player/play', { context_uri: uri }); }
}

module.exports = { Spotify, parseSpotifyLink, REDIRECT_URI, SCOPES, PORT };
