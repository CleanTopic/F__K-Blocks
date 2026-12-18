import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ZapretApi, ZapretState } from '../shared/contracts';

/** IPC channel names; must stay in sync with src/main/index.ts. */
const Channel = {
  inspect: 'zapret:inspect',
  getState: 'zapret:get-state',
  setEnabled: 'zapret:set-enabled',
  restart: 'zapret:restart',
  getSettings: 'zapret:get-settings',
  updateSettings: 'zapret:update-settings',
  state: 'zapret:state',
  minimize: 'zapret:window-minimize',
  toggleMaximize: 'zapret:window-toggle-maximize',
  close: 'zapret:window-close',
} as const;

const api: ZapretApi = {
  inspect: () => ipcRenderer.invoke(Channel.inspect),
  getState: () => ipcRenderer.invoke(Channel.getState),
  setEnabled: (enabled) => ipcRenderer.invoke(Channel.setEnabled, enabled === true),
  restartSelection: () => ipcRenderer.invoke(Channel.restart),
  getSettings: () => ipcRenderer.invoke(Channel.getSettings),
  updateSettings: (settings) => ipcRenderer.invoke(Channel.updateSettings, settings),
  onState(listener) {
    const wrapped = (_event: IpcRendererEvent, state: ZapretState) => listener(state);
    ipcRenderer.on(Channel.state, wrapped);
    return () => {
      ipcRenderer.removeListener(Channel.state, wrapped);
    };
  },
  minimize: () => ipcRenderer.invoke(Channel.minimize),
  toggleMaximize: () => ipcRenderer.invoke(Channel.toggleMaximize),
  close: () => ipcRenderer.invoke(Channel.close),
};

contextBridge.exposeInMainWorld('zapret', api);
