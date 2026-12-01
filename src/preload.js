'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('comic', {
  platform: process.platform,
  windowControl: (action) => ipcRenderer.send('window-control', action),
  onWindowState: (callback) => ipcRenderer.on('window-state', (_event, windowState) => callback(windowState)),
  library: () => ipcRenderer.invoke('library'),
  importPages: () => ipcRenderer.invoke('import-pages'),
  createComic: (name) => ipcRenderer.invoke('create-comic', name),
  renameComic: (id, name) => ipcRenderer.invoke('rename-comic', id, name),
  deleteComic: (id) => ipcRenderer.invoke('delete-comic', id),
  movePages: (sourceId, destinationId, ids) => ipcRenderer.invoke('move-pages', sourceId, destinationId, ids),
  acceptGroup: (name, ids) => ipcRenderer.invoke('accept-group', name, ids),
  acceptAllGroups: (groups) => ipcRenderer.invoke('accept-all-groups', groups),
  saveOrder: (comicId, ids) => ipcRenderer.invoke('save-order', comicId, ids),
  removePages: (comicId, ids) => ipcRenderer.invoke('remove-pages', comicId, ids),
  renameToOrder: (comicId) => ipcRenderer.invoke('rename-to-order', comicId),
  thumb: (file) => ipcRenderer.invoke('thumb', file),
  imageUrl: (file) => ipcRenderer.invoke('image-url', file),
  reveal: (target) => ipcRenderer.invoke('reveal', target)
});
