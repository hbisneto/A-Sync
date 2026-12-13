// preload.js - Electron Preload Script

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getDevices: () => ipcRenderer.invoke('adb:devices'),
  getStorage: deviceId => ipcRenderer.invoke('adb:getStorage', deviceId),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  listFiles: (deviceId, remotePath) => ipcRenderer.invoke('adb:listFiles', deviceId, remotePath),
  pullFile: options => ipcRenderer.invoke('adb:pullFile', options),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: partial => ipcRenderer.invoke('settings:set', partial)
});
