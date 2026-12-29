const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("quarterdeck", {
  selectDirectory: () => ipcRenderer.invoke("quarterdeck:select-directory"),
  updater: {
    install: () => ipcRenderer.invoke("quarterdeck:update-install"),
    onProgress: (callback) => {
      if (typeof callback !== "function") return () => {};
      const listener = (_event, progress) => {
        try {
          callback(progress);
        } catch {
          // ignore listener errors
        }
      };
      ipcRenderer.on("quarterdeck:update-progress", listener);
      return () => ipcRenderer.removeListener("quarterdeck:update-progress", listener);
    },
  },
});
