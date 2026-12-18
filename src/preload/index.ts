import { contextBridge, ipcRenderer } from 'electron';
import type { ZapretApi } from '../shared/contracts';
const api: ZapretApi = { inspect: () => ipcRenderer.invoke('zapret:inspect') };
contextBridge.exposeInMainWorld('zapret', api);
