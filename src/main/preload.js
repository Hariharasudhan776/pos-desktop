'use strict';

/**
 * The entire surface the renderer is allowed to touch.
 *
 * Each entry is a named operation, not a general-purpose escape hatch. There is
 * deliberately no `query(sql)` here: exposing one would hand arbitrary SQL
 * execution to the least trusted process in the application.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pos', {
  listProducts: () => ipcRenderer.invoke('products:list'),
  scan: (barcode) => ipcRenderer.invoke('products:scan', barcode),
  checkout: (request) => ipcRenderer.invoke('sales:checkout', request),
  getSale: (saleId) => ipcRenderer.invoke('sales:get', saleId),
});
