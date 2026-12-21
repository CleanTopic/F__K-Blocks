/** Shared contract between Electron main/preload and the renderer. */
export type CheckStatus = 'passed' | 'warning' | 'failed' | 'skipped' | 'unknown';

export type InspectionStatus = 'ready' | 'warning' | 'failed' | 'not-found';

/** Only the bundled engine resources are ever inspected. */
export type InstallationSource = 'bundled';

/** Paths are absolute filesystem paths. Missing files are represented by null. */
export interface Installation {
  root: string | null;
  /** Loopback SOCKS5 port for the bundled macOS engine only. */
  macProxyPort?: number;
  winws2Path: string | null;
  luaFiles: string[];
  source: InstallationSource;
}

export interface CheckResult {
  id: string;
  label: string;
  status: CheckStatus;
  message: string;
  path?: string | null;
}

export interface InspectionReport {
  installation: Installation;
  checks: CheckResult[];
  status: InspectionStatus;
  luaInitArgs: string[];
  checkedAt: string;
}

/** `generating`: the ready-made strategies failed and the automatic search (blockcheck2 algorithm) is running. */
export type ZapretPhase = 'off' | 'checking' | 'testing' | 'generating' | 'on' | 'stopping' | 'error';

/** A strategy found by the automatic search and remembered in the preferences. */
export interface GeneratedStrategy {
  /** `auto-` + 8 hex digits; derived from `args`. */
  id: string;
  /** Short Russian label of the candidate. */
  name: string;
  /** Desync arguments of the TLS profile (an allowlisted candidate of src/engine/blockcheck). */
  args: string[];
  /** Desync arguments of the HTTP profile (port 80), when the search had to change it; otherwise absent or null. */
  httpArgs?: string[] | null;
  /** Desync arguments of the QUIC profile, when the search had to change it; otherwise absent or null. */
  quicArgs?: string[] | null;
  /** ISO 8601 date of the search that found it. */
  createdAt: string;
  /** ISO 8601 time this strategy last passed the check on this computer; absent in files of older versions. */
  lastSuccessAt?: string;
  /** zapret2 version it was found with, e.g. "v1.0.4". */
  zapretVersion: string;
}

export interface ProbeResult {
  domainStrategy?: string;
  /** Stable id of the service this probe belongs to ("discord", "youtube", a custom id or "control"). */
  serviceId: string;
  /** Display name of the service. */
  service: string;
  /** True when this result decides whether its service counts as available. */
  decisive: boolean;
  target: string;
  protocol: string;
  ok: boolean;
  latencyMs: number | null;
  /** How long the request took, whatever its result (a log aid); absent in results of older callers. */
  elapsedMs?: number;
  detail: string;
}

export interface ProbeReport {
  ok: boolean;
  score: number;
  offline: boolean;
  summary: string;
  results: ProbeResult[];
}

export interface BrowserProxyState {
  pacUrl?: string;
  phase: 'off' | 'starting' | 'on' | 'stopping' | 'error';
  detail: string;
}

export interface ZapretState {
  browserProxy?: BrowserProxyState;
  phase: ZapretPhase;
  enabled: boolean;
  detail: string;
  strategy: string | null;
  progress: { current: number; total: number } | null;
  report: InspectionReport | null;
  results: ProbeResult[];
  /** The strategy found by the automatic search, if any; tried right after the last working one. */
  generatedStrategy: GeneratedStrategy | null;
}

export type BuiltinServiceId = 'discord' | 'youtube';

/** How thorough the automatic strategy search is (src/engine/blockcheck: SearchMode). */
export type AutoSearchMode = 'fast' | 'full';

/** A service added by the user: its domains are both probed and bypassed. */
export interface CustomService {
  id: string;
  name: string;
  /** Normalised (punycode, lower-case) domains; subdomains are covered automatically. */
  domains: string[];
  /** Optional http(s) URL on one of the domains used for the availability probe. */
  url: string | null;
  /** Whether the service takes part in strategy selection (its domains are bypassed either way). */
  enabled: boolean;
}

/** User-editable settings stored in userData/preferences.json. */
export interface UserSettings {
  /** Per-built-in "check during strategy selection" switches. Built-ins cannot be removed. */
  builtin: Record<BuiltinServiceId, boolean>;
  services: CustomService[];
  /** Domains (with subdomains) that must never be bypassed, e.g. banks and government portals. */
  exclusions: string[];
  /** Windows only. A nonempty set replaces service-based selection with live per-process matching. */
  zapretApps?: string[];
  useGitHubLogin?: boolean;
  /** Automatic search: `fast` tries the most promising variants (a few minutes), `full` tries all of them. */
  autoSearch: AutoSearchMode;
}

export interface SettingsIssue {
  /** Dotted path of the offending field, e.g. "services.0.domains.1" or "exclusions.2". */
  path: string;
  message: string;
}

export type SettingsUpdateResult = { ok: true; settings: UserSettings } | { ok: false; issues: SettingsIssue[] };

/** A published GitHub release newer than the running app. `url` is always a releases page of this project. */
export interface ReleaseInfo {
  /** Normalised version without a leading "v", e.g. "1.2.3". */
  version: string;
  url: string;
  /** Release notes as plain text (trimmed to a safe length). */
  notes?: string;
}

/** `error` is only ever the result of a manual check; automatic checks fail silently. */
export type UpdateState =
  { status: 'none' } | ({ status: 'available' } & ReleaseInfo) | { status: 'error'; message?: string };

/** Experimental VPN (sing-box / AmneziaWG). Secrets never leave the main process: the renderer only sees this metadata. */
export type VpnProfileKind = 'vless' | 'awg';

export interface VpnProfileInfo {
  id: string;
  name: string;
  kind: VpnProfileKind;
  subscription?: string;
  subscriptionId?: string;
  /** "host:port" of the server. */
  endpoint: string;
  /** Short human description without secrets, e.g. "Reality · xtls-rprx-vision". */
  summary: string;
}

/**
 * `all`: everything goes through the VPN except the bypass list; `selected`: only the programs in `selectedApps` do
 * (sing-box); with AmneziaWG the whole tunnel carries everything and `selectedApps` is only the kill-switch scope.
 */
export type VpnRoutingMode = 'all' | 'selected';

/** Stored in preferences (v5, extended without a version bump: missing fields read as the defaults). App lists hold absolute Windows paths of .exe files. */
export type AppRoute = 'cisco' | 'vless' | 'zapret' | 'direct';
export interface AppRule {
  path: string;
  route: AppRoute;
}
export interface RouteSample {
  path: string;
  adapters: string[];
  count: number;
}
export interface SiteRoute {
  address: string;
  adapter: string;
  publicIp?: string;
  host: string;
}
export interface RouteReport {
  apps: RouteSample[];
  sites: SiteRoute[];
  message?: string;
}
export interface CiscoIsolationState {
  enabled: boolean;
  active: boolean;
  message?: string;
}
export interface CiscoStatus {
  ipv4Mode?: string;
  ipv6Mode?: string;
  installed: boolean;
  connected: boolean;
  adapter?: string;
  addresses: string[];
  message?: string;
}

export interface VpnSettings {
  ciscoApps?: string[];
  zapretApps?: string[];
  /** The experimental mode switch; the VPN cannot be connected while it is off (default). */
  experimental: boolean;
  activeProfileId: string | null;
  routingMode: VpnRoutingMode;
  /** Programs that use the VPN in `selected` mode. */
  selectedApps: string[];
  /**
   * In `selected` mode: while connecting and after the VPN dies, those programs get no network except through the
   * tunnel, until explicitly unblocked (Windows Firewall rules that outlive the app).
   */
  killSwitch: boolean;
  /**
   * With the kill switch: no program may send a DNS query (UDP/TCP 53, DoT 853) except from the tunnel's own address,
   * so while the tunnel is down the names of the selected programs cannot leak to the DNS servers of the physical
   * network. The price: until the tunnel is back, no program resolves names. On by default.
   */
  strictDns: boolean;
  /** Programs whose traffic goes around the VPN (direct); used in `all` mode. */
  bypassApps: string[];
  /** Programs that are denied network access. */
  blockedApps: string[];
  /** Also add Windows Firewall rules for blocked programs while connected (needs administrator rights). */
  blockWithFirewall: boolean;
}

/** `reconnecting`: the VPN dropped and is being restored; `blocked`: kill-switch rules are active but there is no VPN. */
export type VpnPhase = 'off' | 'starting' | 'on' | 'stopping' | 'error' | 'reconnecting' | 'blocked';
export type VpnAppList = 'bypass' | 'blocked' | 'selected';

export interface VpnState {
  appRoutes?: AppRule[];
  ciscoInstalled?: boolean;
  phase: VpnPhase;
  detail: string;
  /** False outside Windows and macOS. */
  supported: boolean;
  /** macOS: only VLESS through a TUN started with administrator rights; no Sandbox, kill switch, Cisco or AmneziaWG. */
  macos?: boolean;
  /** Whether the engine binary of the active profile is installed (see scripts/fetch-engines). */
  engineInstalled: boolean;
  /** Kill-switch firewall rules are installed right now (they outlive the app until explicitly unblocked). */
  killSwitchActive: boolean;
  settings: VpnSettings;
  profiles: VpnProfileInfo[];
  /** Last redacted engine log lines. */
  log: string[];
}

export type VpnResult =
  { ok: true; state: VpnState; added?: number; skipped?: number } | { ok: false; message: string };

export interface InstalledApp {
  name: string;
  path: string;
  /** A small PNG data URL or null if Windows has no icon. */
  icon: string | null;
}

export interface VpnApi {
  ciscoIsolation(enabled?: boolean): Promise<CiscoIsolationState>;
  routeCheck(host?: string): Promise<RouteReport>;
  applyRoutes(rules: AppRule[]): Promise<VpnResult>;
  ciscoStatus(): Promise<CiscoStatus>;
  ciscoAction(action: 'connect' | 'disconnect', host?: string): Promise<CiscoStatus>;
  openCisco(): Promise<VpnResult>;
  refreshSubscription(profileId: string): Promise<VpnResult>;
  listInstalledApps(): Promise<InstalledApp[]>;
  installedAppIcon(path: string): Promise<string | null>;
  applySandbox(paths: string[]): Promise<VpnResult>;
  selectInstalledApp(path: string): Promise<VpnResult>;
  getState(): Promise<VpnState>;
  setExperimental(enabled: boolean): Promise<VpnResult>;
  /** Imports VLESS links, an HTTPS subscription or AmneziaWG text in the main process and stores it. */
  importProfile(text: string): Promise<VpnResult>;
  /** Opens a file dialog for a .conf file; `ok: false` with an empty message means the user cancelled. */
  importProfileFile(): Promise<VpnResult>;
  removeProfile(id: string): Promise<VpnResult>;
  selectProfile(id: string): Promise<VpnResult>;
  /** Opens a file dialog for a .exe and adds it to the list. An empty message means the user cancelled. */
  addApp(list: VpnAppList): Promise<VpnResult>;
  removeApp(list: VpnAppList, path: string): Promise<VpnResult>;
  setBlockWithFirewall(enabled: boolean): Promise<VpnResult>;
  setRoutingMode(mode: VpnRoutingMode): Promise<VpnResult>;
  setKillSwitch(enabled: boolean): Promise<VpnResult>;
  setStrictDns(enabled: boolean): Promise<VpnResult>;
  /** Also reconnects from the `blocked` phase. */
  connect(): Promise<VpnResult>;
  /** Also removes the kill-switch rules (the explicit "unblock" from the `blocked` phase). */
  disconnect(unblock?: boolean): Promise<VpnResult>;
  onState(listener: (state: VpnState) => void): () => void;
}

export interface ZapretApi {
  vpn: VpnApi;
  inspect(): Promise<InspectionReport>;
  getState(): Promise<ZapretState>;
  setEnabled(enabled: boolean): Promise<ZapretState>;
  /** Stops the engine (if running) and starts a fresh strategy selection with the saved settings. */
  restartSelection(): Promise<ZapretState>;
  /** Forgets the automatically found strategy; when it is the active one a new selection starts. */
  resetGeneratedStrategy(): Promise<ZapretState>;
  /** Copies the application journal (selection, candidates, probe results) to the clipboard; `file` is where it is stored. */
  copyLog(): Promise<{ lines: number; file: string | null }>;
  getSettings(): Promise<UserSettings>;
  /** The main process validates and normalises `settings`; invalid input is reported, never stored. */
  updateSettings(settings: UserSettings): Promise<SettingsUpdateResult>;
  onState(listener: (state: ZapretState) => void): () => void;
  waitForStartup?(): Promise<void>;
  getUpdateState(): Promise<UpdateState>;
  /** Manual check: ignores the 24 h throttle and the "enabled" switch, never installs anything. */
  checkForUpdates(): Promise<UpdateState>;
  installUpdate?(): Promise<boolean>;
  /** Opens the page of the release the main process knows about; the renderer cannot pass a URL. */
  openReleasePage(): Promise<boolean>;
  /** Opens the donation page of a known service; the main process owns the URLs. False when not configured. */
  openDonate(id: 'boosty' | 'donationAlerts'): Promise<boolean>;
  /** Remembers the current version as skipped; a newer one is announced again. */
  dismissUpdate(): Promise<UpdateState>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  setBrowserProxy(enabled: boolean, mode?: 'system' | 'manual'): Promise<ZapretState>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    zapret: ZapretApi;
  }
}
