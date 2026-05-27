const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("batchApi", {
  selectFolders: () => ipcRenderer.invoke("folders:select"),
  createJobs: (payload) => ipcRenderer.invoke("jobs:create", payload),
  startJob: (jobId) => ipcRenderer.invoke("jobs:start", jobId),
  pauseJob: (jobId) => ipcRenderer.invoke("jobs:pause", jobId),
  cancelJob: (jobId) => ipcRenderer.invoke("jobs:cancel", jobId),
  retryJob: (jobId) => ipcRenderer.invoke("jobs:retry", jobId),
  deleteJob: (jobId) => ipcRenderer.invoke("jobs:delete", jobId),
  updateSettings: (settings) => ipcRenderer.invoke("settings:update", settings),
  getState: () => ipcRenderer.invoke("jobs:state"),
  revealFile: (filePath) => ipcRenderer.invoke("files:reveal", filePath),
  imageUrl: (filePath) => ipcRenderer.invoke("files:image-url", filePath),
  onState: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on("jobs:state", listener);
    return () => ipcRenderer.removeListener("jobs:state", listener);
  }
});
