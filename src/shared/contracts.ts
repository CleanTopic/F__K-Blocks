/** Shared contract between Electron main/preload and the renderer. */
export type CheckStatus = "passed" | "warning" | "failed" | "skipped" | "unknown";

export type InspectionStatus = "ready" | "warning" | "failed" | "not-found";

/** Only the bundled zapret2 resources are ever inspected. */
export type InstallationSource = "bundled";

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
  service: string;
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

export interface ZapretApi {
  inspect(): Promise<InspectionReport>;
  getState(): Promise<ZapretState>;
  setEnabled(enabled: boolean): Promise<ZapretState>;
  onState(listener: (state: ZapretState) => void): () => void;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  close(): Promise<void>;
}

declare global {
  interface Window {
    zapret: ZapretApi;
  }
}

