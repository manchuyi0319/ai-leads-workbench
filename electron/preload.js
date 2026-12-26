// electron/preload.js —— 只把明确列出的桌面能力暴露给页面
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wbNative', {
  getVersion: () => ipcRenderer.invoke('wb:getVersion'),
  createShortcut: () => ipcRenderer.invoke('wb:createShortcut'),
  checkUpdate: () => ipcRenderer.invoke('wb:checkUpdate'),
  applyUpdate: () => ipcRenderer.invoke('wb:applyUpdate'),
  openExternal: (url) => ipcRenderer.invoke('wb:openExternal', url),
  reveal: (p) => ipcRenderer.invoke('wb:reveal', p),
  openPath: (p) => ipcRenderer.invoke('wb:openPath', p),
  onUpdateProgress: (cb) => {
    const fn = (_e, p) => { try { cb(p); } catch (e) {} };
    ipcRenderer.on('wb:updateProgress', fn);
    return () => ipcRenderer.removeListener('wb:updateProgress', fn);
  },
});
