import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { UpdateState, VpnApi, VpnState, ZapretApi, ZapretState } from '../shared/contracts';

/** IPC channel names; must stay in sync with src/main/index.ts. */
const Channel = {
  inspect: 'zapret:inspect',
  getState: 'zapret:get-state',
  setEnabled: 'zapret:set-enabled',
  restart: 'zapret:restart',
  resetGenerated: 'zapret:reset-generated-strategy',
  copyLog: 'zapret:copy-log',
  getSettings: 'zapret:get-settings',
  updateSettings: 'zapret:update-settings',
  state: 'zapret:state',
  waitForStartup: 'zapret:wait-for-startup',
  getUpdateState: 'zapret:get-update-state',
  installUpdate: 'zapret:install-update',
  checkForUpdates: 'zapret:check-for-updates',
  openReleasePage: 'zapret:open-release-page',
  openDonate: 'zapret:open-donate',
  dismissUpdate: 'zapret:dismiss-update',
  updateState: 'zapret:update-state',
  setBrowserProxy: 'zapret:set-browser-proxy',
  minimize: 'zapret:window-minimize',
  toggleMaximize: 'zapret:window-toggle-maximize',
  close: 'zapret:window-close',
} as const;

const VpnChannel = {
  ciscoIsolation: 'vpn:cisco-isolation',
  routeCheck: 'vpn:route-check',
  ciscoStatus: 'vpn:cisco-status',
  ciscoAction: 'vpn:cisco-action',
  applyRoutes: 'vpn:apply-routes',
  openCisco: 'vpn:open-cisco',
  refreshSubscription: 'vpn:refresh-subscription',
  getState: 'vpn:get-state',
  setExperimental: 'vpn:set-experimental',
  importProfile: 'vpn:import-profile',
  importProfileFile: 'vpn:import-profile-file',
  removeProfile: 'vpn:remove-profile',
  selectProfile: 'vpn:select-profile',
  listInstalledApps: 'vpn:list-installed-apps',
  installedAppIcon: 'vpn:installed-app-icon',
  applySandbox: 'vpn:apply-sandbox',
  selectInstalledApp: 'vpn:select-installed-app',
  addApp: 'vpn:add-app',
  removeApp: 'vpn:remove-app',
  setBlockWithFirewall: 'vpn:set-block-with-firewall',
  setRoutingMode: 'vpn:set-routing-mode',
  setKillSwitch: 'vpn:set-kill-switch',
  setStrictDns: 'vpn:set-strict-dns',
  connect: 'vpn:connect',
  disconnect: 'vpn:disconnect',
  state: 'vpn:state',
} as const;

const vpn: VpnApi = {
  ciscoIsolation: (enabled) => ipcRenderer.invoke(VpnChannel.ciscoIsolation, enabled),
  routeCheck: (host) => ipcRenderer.invoke(VpnChannel.routeCheck, host),
  ciscoStatus: () => ipcRenderer.invoke(VpnChannel.ciscoStatus),
  ciscoAction: (action, host) => ipcRenderer.invoke(VpnChannel.ciscoAction, action, host),
  applyRoutes: (rules) => ipcRenderer.invoke(VpnChannel.applyRoutes, rules),
  openCisco: () => ipcRenderer.invoke(VpnChannel.openCisco),
  refreshSubscription: (id) => ipcRenderer.invoke(VpnChannel.refreshSubscription, String(id)),
  getState: () => ipcRenderer.invoke(VpnChannel.getState),
  setExperimental: (enabled) => ipcRenderer.invoke(VpnChannel.setExperimental, enabled === true),
  importProfile: (text) => ipcRenderer.invoke(VpnChannel.importProfile, String(text)),
  importProfileFile: () => ipcRenderer.invoke(VpnChannel.importProfileFile),
  removeProfile: (id) => ipcRenderer.invoke(VpnChannel.removeProfile, String(id)),
  selectProfile: (id) => ipcRenderer.invoke(VpnChannel.selectProfile, String(id)),
  listInstalledApps: () => ipcRenderer.invoke(VpnChannel.listInstalledApps),
  installedAppIcon: (file) => ipcRenderer.invoke(VpnChannel.installedAppIcon, file),
  applySandbox: (paths) => ipcRenderer.invoke(VpnChannel.applySandbox, paths),
  selectInstalledApp: (path) => ipcRenderer.invoke(VpnChannel.selectInstalledApp, path),
  // Manual additions still use the main process file dialog.
  addApp: (list) => ipcRenderer.invoke(VpnChannel.addApp, list),
  removeApp: (list, path) => ipcRenderer.invoke(VpnChannel.removeApp, list, String(path)),
  setBlockWithFirewall: (enabled) => ipcRenderer.invoke(VpnChannel.setBlockWithFirewall, enabled === true),
  setRoutingMode: (mode) => ipcRenderer.invoke(VpnChannel.setRoutingMode, mode),
  setKillSwitch: (enabled) => ipcRenderer.invoke(VpnChannel.setKillSwitch, enabled === true),
  setStrictDns: (enabled) => ipcRenderer.invoke(VpnChannel.setStrictDns, enabled === true),
  connect: () => ipcRenderer.invoke(VpnChannel.connect),
  disconnect: (unblock = false) => ipcRenderer.invoke(VpnChannel.disconnect, unblock),
  onState(listener) {
    const wrapped = (_event: IpcRendererEvent, state: VpnState) => listener(state);
    ipcRenderer.on(VpnChannel.state, wrapped);
    return () => {
      ipcRenderer.removeListener(VpnChannel.state, wrapped);
    };
  },
};

const api: ZapretApi = {
  vpn,
  inspect: () => ipcRenderer.invoke(Channel.inspect),
  getState: () => ipcRenderer.invoke(Channel.getState),
  setEnabled: (enabled) => ipcRenderer.invoke(Channel.setEnabled, enabled === true),
  restartSelection: () => ipcRenderer.invoke(Channel.restart),
  resetGeneratedStrategy: () => ipcRenderer.invoke(Channel.resetGenerated),
  copyLog: () => ipcRenderer.invoke(Channel.copyLog),
  getSettings: () => ipcRenderer.invoke(Channel.getSettings),
  updateSettings: (settings) => ipcRenderer.invoke(Channel.updateSettings, settings),
  onState(listener) {
    const wrapped = (_event: IpcRendererEvent, state: ZapretState) => listener(state);
    ipcRenderer.on(Channel.state, wrapped);
    return () => {
      ipcRenderer.removeListener(Channel.state, wrapped);
    };
  },
  waitForStartup: () => ipcRenderer.invoke(Channel.waitForStartup),
  getUpdateState: () => ipcRenderer.invoke(Channel.getUpdateState),
  ...(process.platform === 'win32' ? { installUpdate: () => ipcRenderer.invoke(Channel.installUpdate) } : {}),
  checkForUpdates: () => ipcRenderer.invoke(Channel.checkForUpdates),
  // No arguments: the main process opens only the release it found itself.
  openReleasePage: () => ipcRenderer.invoke(Channel.openReleasePage),
  // Only an id: the main process looks the URL up itself.
  openDonate: (id) => ipcRenderer.invoke(Channel.openDonate, id),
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
