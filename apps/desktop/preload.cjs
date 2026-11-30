const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fish', Object.freeze({
  getSnapshot: () => ipcRenderer.invoke('fish:snapshot'),
  configureConnection: (baseUrl, key) => ipcRenderer.invoke('fish:configure', { baseUrl, key }),
  submitMessage: text => ipcRenderer.invoke('fish:submit', text),
  cancelAttachmentUpload: () => ipcRenderer.invoke('fish:cancel-attachment-upload'),
  chooseAttachments: () => ipcRenderer.invoke('fish:choose-attachments'),
  addAttachments: files => ipcRenderer.invoke('fish:add-attachments', files),
  removeAttachment: id => ipcRenderer.invoke('fish:remove-attachment', id),
  previewAttachment: (messageId, index) => ipcRenderer.invoke('fish:preview-attachment', { messageId, index }),
  saveAttachment: (messageId, index) => ipcRenderer.invoke('fish:save-attachment', { messageId, index }),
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
