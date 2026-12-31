const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('squeezebox', {
  isDesktop: true,
  platform: process.platform,
  revealInFolder: (filePath) => ipcRenderer.invoke('reveal-in-folder', filePath),
  getAppVersion: () => ipcRenderer.invoke('get-app-version')
});
