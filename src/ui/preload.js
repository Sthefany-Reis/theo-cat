'use strict';
// Bridge for Theo's windows (Music, Ask Theo). Pages can only call the "theo" channel and listen
// to the events below; no Node access, and the API key never comes this way.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = ['chat:update', 'chat:delta', 'chat:busy'];

contextBridge.exposeInMainWorld('theo', {
  invoke: (channel, payload) => ipcRenderer.invoke('theo', channel, payload),
  on: (event, cb) => { if (EVENTS.includes(event)) ipcRenderer.on(event, (_e, d) => cb(d)); },
  // the real path of a file dropped onto the window (only files the user chose to drop)
  pathForFile: file => { try { return webUtils.getPathForFile(file); } catch (e) { return ''; } },
});
