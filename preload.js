const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getDevices: () => ipcRenderer.invoke('adb:devices'),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  listFiles: (deviceId, remotePath) => ipcRenderer.invoke('adb:listFiles', deviceId, remotePath),
  pullFile: (options) => ipcRenderer.invoke('adb:pullFile', options),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (partial) => ipcRenderer.invoke('settings:set', partial)
});
