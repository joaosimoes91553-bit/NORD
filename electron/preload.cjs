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
      const singleListener = (_event, payload) => cb(payload);
      const batchListener = (_event, batch) => {
        if (!Array.isArray(batch)) return;
        for (let i = 0; i < batch.length; i++) {
          cb(batch[i]);
        }
      };
      ipcRenderer.on('native-midi:message', singleListener);
      ipcRenderer.on('native-midi:messages', batchListener);
      return () => {
        ipcRenderer.removeListener('native-midi:message', singleListener);
        ipcRenderer.removeListener('native-midi:messages', batchListener);
      };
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
    scanDefaultRoots: () => ipcRenderer.invoke('library:scan-default-roots'),
    openFolder: (folderPath) => ipcRenderer.invoke('library:open-folder', folderPath),
    pickFolder: () => ipcRenderer.invoke('library:pick-folder'),
    pickFiles: () => ipcRenderer.invoke('library:pick-files'),
    importPaths: (filePaths, category, subcategory) =>
      ipcRenderer.invoke('library:import-paths', { filePaths, category, subcategory }),
    importBuffer: (fileName, data, category, subcategory) =>
      ipcRenderer.invoke('library:import-buffer', { fileName, data, category, subcategory }),
    deleteFile: (relPath) => ipcRenderer.invoke('library:delete-file', { relPath }),
    scanFolder: (folderPath) => ipcRenderer.invoke('library:scan-folder', folderPath),
    readFile: (folderPath, relPath) => ipcRenderer.invoke('library:read-file', { folderPath, relPath }),
  },
});
