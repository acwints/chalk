const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chalk', {
  begin: formats => ipcRenderer.invoke('chalk:begin', formats),
  append: (kind, bytes) => ipcRenderer.invoke('chalk:append', kind, bytes),
  finish: () => ipcRenderer.invoke('chalk:finish'),
  stop: () => ipcRenderer.send('chalk:stop'),
  fail: message => ipcRenderer.send('chalk:fail', message),
  onStop: handler => ipcRenderer.on('chalk:stop', () => handler()),
  onDrawing: handler => ipcRenderer.on('chalk:drawing', (_, enabled) => handler(enabled)),
  onUndo: handler => ipcRenderer.on('chalk:undo', () => handler()),
  onClear: handler => ipcRenderer.on('chalk:clear', () => handler()),
});
