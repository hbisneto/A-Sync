// preload.js - Electron Preload Script

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getDevices: () => ipcRenderer.invoke('adb:devices'),
  getStorage: deviceId => ipcRenderer.invoke('adb:getStorage', deviceId),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  listFiles: (deviceId, remotePath) => ipcRenderer.invoke('adb:listFiles', deviceId, remotePath),
  startSync: options => ipcRenderer.invoke('sync:start', options),
  cancelSync: () => ipcRenderer.invoke('sync:cancel'),
  onSyncProgress: callback => {
    const listener = (_, progress) => callback(progress);
    ipcRenderer.on('sync:progress', listener);
    return () => ipcRenderer.removeListener('sync:progress', listener);
  },
  getHistory: limit => ipcRenderer.invoke('history:get', limit),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: partial => ipcRenderer.invoke('settings:set', partial)
});
