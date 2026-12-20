'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  platform: process.platform,
  midi: {
    getStatus: () => ipcRenderer.invoke('native-midi:status'),
    refreshPorts: () => ipcRenderer.invoke('native-midi:refresh'),
    sendOutput: (portName, bytes) => ipcRenderer.send('native-midi:send', { portName, bytes }),
    onMessage: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, payload) => cb(payload);
      ipcRenderer.on('native-midi:message', listener);
      return () => ipcRenderer.removeListener('native-midi:message', listener);
    },
    onPortsChanged: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_event, status) => cb(status);
      ipcRenderer.on('native-midi:ports', listener);
      return () => ipcRenderer.removeListener('native-midi:ports', listener);
    },
  },
  asioBridge: {
    ensure: () => ipcRenderer.invoke('asio-bridge:ensure'),
    onReady: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = () => cb();
      ipcRenderer.on('asio-bridge:ready', listener);
      return () => ipcRenderer.removeListener('asio-bridge:ready', listener);
    },
  },
  library: {
    getDefaultFolder: () => ipcRenderer.invoke('library:default-folder'),
    pickFolder: () => ipcRenderer.invoke('library:pick-folder'),
    scanFolder: (folderPath) => ipcRenderer.invoke('library:scan-folder', folderPath),
    readFile: (folderPath, relPath) => ipcRenderer.invoke('library:read-file', { folderPath, relPath }),
  },
});
