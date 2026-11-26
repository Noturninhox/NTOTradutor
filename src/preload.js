'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('nto', {
  init: () => ipcRenderer.invoke('init'),
  saveConfig: (c) => ipcRenderer.invoke('save-config', c),
  pickGame: (mode) => ipcRenderer.invoke('pick-game', mode),
  detect: (p) => ipcRenderer.invoke('detect', p),
  extract: (a) => ipcRenderer.invoke('extract', a),
  stats: (t) => ipcRenderer.invoke('stats', t),
  units: (q) => ipcRenderer.invoke('units', q),
  setSelected: (a) => ipcRenderer.invoke('set-selected', a),
  setTranslation: (a) => ipcRenderer.invoke('set-translation', a),
  translate: (s) => ipcRenderer.invoke('translate', s),
  cancel: () => ipcRenderer.invoke('cancel'),
  apply: (a) => ipcRenderer.invoke('apply', a),
  restore: (p) => ipcRenderer.invoke('restore', p),
  openFolder: (p) => ipcRenderer.invoke('open-folder', p),
  openUrl: (u) => ipcRenderer.invoke('open-url', u),
  pathForFile: (f) => webUtils.getPathForFile(f),
  on: (ch, fn) => { const h = (e, d) => fn(d); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); },
});
