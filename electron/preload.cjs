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
});
