const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel, cb) => {
  const handler = (_event, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('pcCompanion', {
  getInitialData: () => ipcRenderer.invoke('app:getInitialData'),
  refreshPhotoCraft: () => ipcRenderer.invoke('pc:refresh'),
  selectPhotoCraftDoc: (index) => ipcRenderer.invoke('pc:selectDoc', index),
  undoPhotoCraft: () => ipcRenderer.invoke('pc:undo'),
  exportToDesktop: () => ipcRenderer.invoke('pc:exportToDesktop'),
  renderPreview: () => ipcRenderer.invoke('pc:renderPreview'),

  refreshAgents: (opts) => ipcRenderer.invoke('agents:refresh', opts || {}),
  probeAgentModels: (agentId) => ipcRenderer.invoke('agents:probeModels', agentId),
  loginAgent: (agentId) => ipcRenderer.invoke('agents:login', agentId),

  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setDockMode: (mode) => ipcRenderer.invoke('dock:setMode', mode),

  stageAttachment: (payload) => ipcRenderer.invoke('chat:stageAttachment', payload),
  pickImageFile: () => ipcRenderer.invoke('chat:pickImageFile'),
  sendMessage: (payload) => ipcRenderer.invoke('chat:sendMessage', payload),
  cancelGeneration: (docKey) => ipcRenderer.invoke('chat:cancel', docKey),
  clearThread: (docKey) => ipcRenderer.invoke('chat:clearThread', docKey),

  onPhotoCraftState: (cb) => subscribe('pc:state', cb),
  onStreamEvent: (cb) => subscribe('chat:stream', cb),
  onAgentsUpdated: (cb) => subscribe('agents:updated', cb),
});
