'use strict';
// A stand-in for accounts.spotify.com + api.spotify.com used by the end-to-end tests.
// It checks the PKCE proof the way Spotify does (sha256(code_verifier) must equal the challenge)
// and can imitate the documented failure cases: Premium required (403), no active device (404), offline.

const http = require('http');
const crypto = require('crypto');

const b64url = buf => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function startMockSpotify() {
  const state = {
    mode: 'ok',              // ok | premium | nodevice | offline
    challenge: null,         // set by the test from the authorize URL
    clientId: null,
    requests: [],            // every API call: {method, path, body}
    track: { name: 'Lofi Study Beats', artists: [{ name: 'Chillhop' }], uri: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', external_urls: { spotify: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC' } },
    playing: false,
    tokenCount: 0,
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const json = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(obj == null ? '' : JSON.stringify(obj)); };

      if (url.pathname === '/api/token' && req.method === 'POST') {
        const f = new URLSearchParams(body);
        if (req.headers['content-type'] !== 'application/x-www-form-urlencoded') return json(400, { error: 'invalid_request', error_description: 'bad content-type' });
        if (f.get('client_secret')) return json(400, { error: 'invalid_request', error_description: 'secret must not be sent' });
        if (f.get('grant_type') === 'authorization_code') {
          const okVerifier = state.challenge && b64url(crypto.createHash('sha256').update(f.get('code_verifier') || '').digest()) === state.challenge;
          if (f.get('code') !== 'test-code' || !okVerifier || f.get('client_id') !== state.clientId ||
              f.get('redirect_uri') !== 'http://127.0.0.1:43821/callback') {
            return json(400, { error: 'invalid_grant', error_description: 'PKCE or code check failed' });
          }
          state.tokenCount++;
          return json(200, { access_token: 'access-' + state.tokenCount, token_type: 'Bearer', scope: 'user-read-currently-playing user-read-playback-state user-modify-playback-state', expires_in: 3600, refresh_token: 'refresh-1' });
        }
        if (f.get('grant_type') === 'refresh_token') {
          if (f.get('refresh_token') !== 'refresh-1') return json(400, { error: 'invalid_grant' });
          state.tokenCount++;
          return json(200, { access_token: 'access-' + state.tokenCount, token_type: 'Bearer', expires_in: 3600 }); // no new refresh token (allowed)
        }
        return json(400, { error: 'unsupported_grant_type' });
      }

      if (url.pathname.startsWith('/v1/')) {
        if (state.mode === 'offline') { req.socket.destroy(); return; }
        if (!/^Bearer access-\d+$/.test(req.headers.authorization || '')) return json(401, { error: { status: 401, message: 'The access token expired' } });
        const p = url.pathname.slice(3);
        state.requests.push({ method: req.method, path: p, body: body ? JSON.parse(body) : null });
        const isControl = p.startsWith('/me/player/') && p !== '/me/player/currently-playing';
        if (isControl && state.mode === 'premium') return json(403, { error: { status: 403, message: 'Player command failed: Premium required', reason: 'PREMIUM_REQUIRED' } });
        if (isControl && state.mode === 'nodevice') return json(404, { error: { status: 404, message: 'Player command failed: No active device found', reason: 'NO_ACTIVE_DEVICE' } });
        if (p === '/me/player' && req.method === 'GET') {
          return json(200, { is_playing: state.playing, item: state.track, device: { name: 'DESKTOP-TEST', type: 'Computer' }, actions: { disallows: {} } });
        }
        if (p === '/me/player/play' && req.method === 'PUT') { state.playing = true; res.writeHead(204); return res.end(); }
        if (p === '/me/player/pause' && req.method === 'PUT') { state.playing = false; res.writeHead(204); return res.end(); }
        if ((p === '/me/player/next' || p === '/me/player/previous') && req.method === 'POST') { res.writeHead(204); return res.end(); }
        return json(404, { error: { status: 404, message: 'Not found' } });
      }
      json(404, { error: 'not found' });
    });
  });

  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`;
    resolve({ base, state, close: () => new Promise(r => server.close(r)) });
  }));
}

module.exports = { startMockSpotify };
