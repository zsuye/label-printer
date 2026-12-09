const { contextBridge, ipcRenderer } = require('electron');

const versions = new Map();
const writes = new Map();
function saveSetting(key, value) {
  const write = (writes.get(key) || Promise.resolve()).catch(() => {}).then(async () => {
    const id = await ipcRenderer.invoke('save-data', key, value, versions.get(key) || null, 'set');
    versions.set(key, id);
  });
  writes.set(key, write);
  return write;
}

contextBridge.exposeInMainWorld('electronAPI', {
  // 打印机相关
  getPrinters: () => ipcRenderer.invoke('get-printers'),
  printPDF: (pdfPath, printerName, copies) => 
    ipcRenderer.invoke('print-pdf', pdfPath, printerName, copies),
  
  // PDF相关
  generatePDF: (labelData, settings) => 
    ipcRenderer.invoke('generate-pdf', labelData, settings),
  previewPDF: (pdfPath) => ipcRenderer.invoke('preview-pdf', pdfPath),
  exportLabelImage: (pdfPath, defaultFileName) =>
    ipcRenderer.invoke('export-label-image', pdfPath, defaultFileName),
  
  // 数据存储
  saveData: saveSetting,
  getData: async key => {
    await writes.get(key)?.catch(() => {});
    const record = await ipcRenderer.invoke('get-data', key);
    versions.set(key, record?.version);
    return record?.value;
  },
  writeLabel: (value, base, kind) => ipcRenderer.invoke('save-data', 'label/' + value.id, value, base, kind),
  syncStatus: () => ipcRenderer.invoke('sync-status'),
  syncNow: () => ipcRenderer.invoke('sync-now'),
  listHistory: trash => ipcRenderer.invoke('list-history', trash),
  viewVersion: id => ipcRenderer.invoke('view-version', id),
  restoreVersion: (id, base) => ipcRenderer.invoke('restore-version', id, base),
  openBackup: () => ipcRenderer.invoke('open-backup'),
  getAllLabels: () => ipcRenderer.invoke('get-all-labels'),
  
  // 导入导出
  exportLabels: () => ipcRenderer.invoke('export-labels'),
  importLabels: () => ipcRenderer.invoke('import-labels')
});
