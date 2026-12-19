import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { UpdateState, ZapretApi, ZapretState } from '../shared/contracts';

/** IPC channel names; must stay in sync with src/main/index.ts. */
const Channel = {
  inspect: 'zapret:inspect',
  getState: 'zapret:get-state',
  setEnabled: 'zapret:set-enabled',
  restart: 'zapret:restart',
  resetGenerated: 'zapret:reset-generated-strategy',
  getSettings: 'zapret:get-settings',
  updateSettings: 'zapret:update-settings',
  state: 'zapret:state',
  getUpdateState: 'zapret:get-update-state',
  checkForUpdates: 'zapret:check-for-updates',
  openReleasePage: 'zapret:open-release-page',
  dismissUpdate: 'zapret:dismiss-update',
  updateState: 'zapret:update-state',
  setBrowserProxy: 'zapret:set-browser-proxy',
  minimize: 'zapret:window-minimize',
  toggleMaximize: 'zapret:window-toggle-maximize',
  close: 'zapret:window-close',
} as const;

const api: ZapretApi = {
  inspect: () => ipcRenderer.invoke(Channel.inspect),
  getState: () => ipcRenderer.invoke(Channel.getState),
  setEnabled: (enabled) => ipcRenderer.invoke(Channel.setEnabled, enabled === true),
  restartSelection: () => ipcRenderer.invoke(Channel.restart),
  resetGeneratedStrategy: () => ipcRenderer.invoke(Channel.resetGenerated),
  getSettings: () => ipcRenderer.invoke(Channel.getSettings),
  updateSettings: (settings) => ipcRenderer.invoke(Channel.updateSettings, settings),
  onState(listener) {
    const wrapped = (_event: IpcRendererEvent, state: ZapretState) => listener(state);
    ipcRenderer.on(Channel.state, wrapped);
    return () => {
      ipcRenderer.removeListener(Channel.state, wrapped);
    };
  },
  getUpdateState: () => ipcRenderer.invoke(Channel.getUpdateState),
  checkForUpdates: () => ipcRenderer.invoke(Channel.checkForUpdates),
  // No arguments: the main process opens only the release it found itself.
  openReleasePage: () => ipcRenderer.invoke(Channel.openReleasePage),
  dismissUpdate: () => ipcRenderer.invoke(Channel.dismissUpdate),
  onUpdateState(listener) {
    const wrapped = (_event: IpcRendererEvent, state: UpdateState) => listener(state);
    ipcRenderer.on(Channel.updateState, wrapped);
    return () => {
      ipcRenderer.removeListener(Channel.updateState, wrapped);
    };
  },
  setBrowserProxy: (enabled, mode = 'system') => ipcRenderer.invoke(Channel.setBrowserProxy, enabled, mode),
  minimize: () => ipcRenderer.invoke(Channel.minimize),
  toggleMaximize: () => ipcRenderer.invoke(Channel.toggleMaximize),
  close: () => ipcRenderer.invoke(Channel.close),
};

contextBridge.exposeInMainWorld('zapret', api);
