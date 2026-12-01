'use strict';
// Bridge for the small assistant panels. Everything goes through one "tabby" channel.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, payload) => ipcRenderer.invoke('tabby', channel, payload),
  onInit: cb => ipcRenderer.on('panel:init', (_e, d) => cb(d)),
  onParams: cb => ipcRenderer.on('panel:params', (_e, d) => cb(d)),
  onData: cb => ipcRenderer.on('panel:data', (_e, d) => cb(d)),
  resize: h => ipcRenderer.send('panel:resize', h),
  close: () => ipcRenderer.send('panel:close'),
});
