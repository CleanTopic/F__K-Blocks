/** Shared contract between Electron main/preload and the renderer. */
export type CheckStatus = 'passed' | 'warning' | 'failed' | 'skipped' | 'unknown';

export type InspectionStatus = 'ready' | 'warning' | 'failed' | 'not-found';

/** Only the bundled zapret2 resources are ever inspected. */
export type InstallationSource = 'bundled';

/** Paths are absolute filesystem paths. Missing files are represented by null. */
export interface Installation {
  root: string | null;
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

export type ZapretPhase = 'off' | 'checking' | 'testing' | 'on' | 'stopping' | 'error';

export interface ProbeResult {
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
  detail: string;
}

export interface ProbeReport {
  ok: boolean;
  score: number;
  offline: boolean;
  summary: string;
  results: ProbeResult[];
}

export interface ZapretState {
  phase: ZapretPhase;
  enabled: boolean;
  detail: string;
  strategy: string | null;
  progress: { current: number; total: number } | null;
  report: InspectionReport | null;
  results: ProbeResult[];
}

export type BuiltinServiceId = 'discord' | 'youtube';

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
  /** Ask api.github.com once a day (shortly after start) whether a newer release exists. */
  checkUpdates: boolean;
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
export type UpdateState = { status: 'none' } | ({ status: 'available' } & ReleaseInfo) | { status: 'error' };

export interface ZapretApi {
  inspect(): Promise<InspectionReport>;
  getState(): Promise<ZapretState>;
  setEnabled(enabled: boolean): Promise<ZapretState>;
  /** Stops the engine (if running) and starts a fresh strategy selection with the saved settings. */
  restartSelection(): Promise<ZapretState>;
  getSettings(): Promise<UserSettings>;
  /** The main process validates and normalises `settings`; invalid input is reported, never stored. */
  updateSettings(settings: UserSettings): Promise<SettingsUpdateResult>;
  onState(listener: (state: ZapretState) => void): () => void;
  getUpdateState(): Promise<UpdateState>;
  /** Manual check: ignores the 24 h throttle and the "enabled" switch, never installs anything. */
  checkForUpdates(): Promise<UpdateState>;
  /** Opens the page of the release the main process knows about; the renderer cannot pass a URL. */
  openReleasePage(): Promise<boolean>;
  /** Remembers the current version as skipped; a newer one is announced again. */
  dismissUpdate(): Promise<UpdateState>;
  onUpdateState(listener: (state: UpdateState) => void): () => void;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    zapret: ZapretApi;
  }
}
