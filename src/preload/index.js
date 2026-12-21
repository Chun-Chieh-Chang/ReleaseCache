'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const api = {
  scan: () => ipcRenderer.invoke('rc:scan'),
  clean: (ids) => ipcRenderer.invoke('rc:clean', ids),
  trimMemory: (opts) => ipcRenderer.invoke('rc:trim-memory', opts),
  purgeStandby: () => ipcRenderer.invoke('rc:purge-standby'),
  killProcesses: (targets) => ipcRenderer.invoke('rc:kill', targets),
  relaunchAdmin: () => ipcRenderer.invoke('rc:relaunch-admin'),
  getLog: () => ipcRenderer.invoke('rc:get-log'),
  exportLog: () => ipcRenderer.invoke('rc:export-log'),
  openLogDir: () => ipcRenderer.invoke('rc:open-log-dir'),
  appInfo: () => ipcRenderer.invoke('rc:app-info'),
  onLog: (callback) => {
    const handler = (_event, entry) => callback(entry);
    ipcRenderer.on('rc:log', handler);
    return () => ipcRenderer.removeListener('rc:log', handler);
  },
};

contextBridge.exposeInMainWorld('rc', Object.freeze(api));
