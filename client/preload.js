'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The ONLY surface exposed to the renderer. No Node.js, no generic ipcRenderer, no file system.
contextBridge.exposeInMainWorld('nodeshare', Object.freeze({
  getConfig: () => ipcRenderer.invoke('config:get'),
  session: Object.freeze({
    load: () => ipcRenderer.invoke('session:load'),
    save: (s) => ipcRenderer.invoke('session:save', s),
    clear: () => ipcRenderer.invoke('session:clear'),
  }),
  notify: (payload) => ipcRenderer.invoke('notify:show', payload),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  onNotificationClick: (cb) => {
    const handler = (_e, conversationId) => cb(conversationId);
    ipcRenderer.on('notify:click', handler);
    return () => ipcRenderer.removeListener('notify:click', handler);
  },
}));
