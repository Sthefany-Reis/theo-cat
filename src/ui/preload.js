'use strict';
// Bridge for Theo's windows (Music, Ask Theo, How to use Theo). Pages can only call the "theo"
// channel and listen to the few events below; no Node access, and the API key never comes this way.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = ['talk:update', 'talk:busy', 'focus:update', 'remind:update'];

contextBridge.exposeInMainWorld('theo', {
  invoke: (channel, payload) => ipcRenderer.invoke('theo', channel, payload),
  on: (event, cb) => { if (EVENTS.includes(event)) ipcRenderer.on(event, (_e, d) => cb(d)); },
});
