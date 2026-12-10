// 网页中可用的桌面功能：只有选择文件夹。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('spEditor', {
  desktop: true,
  pickFolder: () => ipcRenderer.invoke('pick-folder'),
});
