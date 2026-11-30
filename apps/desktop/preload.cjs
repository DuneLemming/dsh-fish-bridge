const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fish', Object.freeze({
  getSnapshot: () => ipcRenderer.invoke('fish:snapshot'),
  configureConnection: (baseUrl, key) => ipcRenderer.invoke('fish:configure', { baseUrl, key }),
  submitMessage: text => ipcRenderer.invoke('fish:submit', text),
  showChat: () => ipcRenderer.invoke('fish:show-chat'),
  toggleChat: () => ipcRenderer.invoke('fish:toggle-chat'),
  hideChat: () => ipcRenderer.invoke('fish:hide-chat'),
  toggleReading: () => ipcRenderer.invoke('fish:reading'),
  showSettings: () => ipcRenderer.invoke('fish:show-settings'),
  hideSettings: () => ipcRenderer.invoke('fish:hide-settings'),
  setTheme: theme => ipcRenderer.invoke('fish:theme', theme),
  setFontSize: fontSize => ipcRenderer.invoke('fish:font-size', fontSize),
  markRead: revision => ipcRenderer.invoke('fish:read', revision),
  showMenu: () => ipcRenderer.invoke('fish:menu'),
  quitApplication: () => ipcRenderer.invoke('fish:quit'),
  movePet: action => ipcRenderer.send('fish:drag', action),
  onState: callback => {
    const listener = (event, state) => callback(state);
    ipcRenderer.on('fish:state', listener);
    return () => ipcRenderer.removeListener('fish:state', listener);
  }
}));
