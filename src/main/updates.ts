import type { ReleaseInfo, UpdateState } from '../shared/contracts';
import type { UpdatePreferences } from '../shared/settings';
import {
  RELEASES_API_URL,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_MAX_RESPONSE_CHARS,
  UPDATE_REQUEST_TIMEOUT_MS,
  UPDATE_SPLASH_MS,
  isNewerVersion,
  isReleaseUrl,
  parseLatestRelease,
} from '../shared/updates';

/** The subset of a fetch Response the checker needs (satisfied by Electron's `net.fetch`). */
export interface UpdateResponse {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export interface UpdateCheckerDeps {
  /** Version of the running app (`app.getVersion()`). */
  currentVersion: string;
  fetch(url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<UpdateResponse>;
  /** Current "check on start" switch and the stored bookkeeping. */
  read(): Promise<{ checkUpdates: boolean; updates: UpdatePreferences }>;
  write(updates: UpdatePreferences): Promise<void>;
  now(): number;
  openExternal(url: string): Promise<void>;
  log(message: string): void;
  onState(state: UpdateState): void;
  timeoutMs?: number;
}

const NONE: UpdateState = { status: 'none' };
const asAvailable = (release: ReleaseInfo): UpdateState => ({ status: 'available', ...release });

type FetchOutcome =
  { kind: 'release'; release: ReleaseInfo } | { kind: 'no-update' } | { kind: 'failed'; reason: string };

/**
 * Checks GitHub for a newer release and keeps the resulting state.
 *
 * Automatic checks (`checkIfDue`) are silent: errors are only logged, the UI state stays as it was.
 * A manual check (`checkNow`) ignores the throttle and the switch and reports errors.
 * Downloading and installing a release requires a separate user action.
 */
export class UpdateChecker {
  private state: UpdateState = NONE;
  private inflight: { manual: boolean; promise: Promise<UpdateState> } | null = null;
  /** Read-modify-write of the stored bookkeeping runs one at a time (dismiss vs. a finishing check). */
  private storage: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: UpdateCheckerDeps) {}

  getState(): UpdateState {
    return this.state;
  }

  /** Derives the state from the stored data (no network): call at start and after the switch changed. */
  async refresh(): Promise<UpdateState> {
    const { checkUpdates, updates } = await this.deps.read();
    return this.setState(checkUpdates ? this.visibleRelease(updates) : NONE);
  }

  /** A real check on every launch. The display time overlaps the request, even when GitHub is offline. */
  async checkBeforeLaunch(): Promise<void> {
    const { checkUpdates, updates } = await this.deps.read();
    if (!checkUpdates) return;
    this.setState(this.visibleRelease(updates));
    const minimum = new Promise<void>((resolve) => setTimeout(resolve, UPDATE_SPLASH_MS));
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, UPDATE_REQUEST_TIMEOUT_MS);
    });
    try {
      await Promise.all([minimum, Promise.race([this.run(false).catch(() => undefined), deadline])]);
    } finally {
      clearTimeout(timer!);
    }
  }

  /** Periodic check while running, only when the last answer is older than 24 h. */
  async checkIfDue(): Promise<UpdateState> {
    const { checkUpdates, updates } = await this.deps.read();
    this.setState(checkUpdates ? this.visibleRelease(updates) : NONE);
    if (!checkUpdates) return this.state;
    const age = this.deps.now() - (updates.lastCheckedAt ?? -Infinity);
    // A last check "in the future" (clock changed) counts as expired.
    if (updates.lastCheckedAt !== null && age >= 0 && age < UPDATE_CHECK_INTERVAL_MS) return this.state;
    return this.run(false);
  }

  /** "Check now": always asks GitHub; a hidden version is shown again because the user asked. */
  checkNow(): Promise<UpdateState> {
    return this.run(true);
  }

  /** Hides the announced version until a newer one appears. */
  async dismiss(): Promise<UpdateState> {
    if (this.state.status !== 'available') return this.state;
    const version = this.state.version;
    await this.locked(async () => {
      const { updates } = await this.deps.read();
      await this.deps.write({ ...updates, dismissedVersion: version });
    });
    return this.setState(NONE);
  }

  /** Opens the release page; the URL comes from the validated state, never from the renderer. */
  async openReleasePage(): Promise<boolean> {
    if (this.state.status !== 'available' || !isReleaseUrl(this.state.url)) return false;
    await this.deps.openExternal(this.state.url);
    return true;
  }

  private locked<T>(task: () => Promise<T>): Promise<T> {
    const run = this.storage.then(task);
    this.storage = run.catch(() => undefined);
    return run;
  }

  private async run(manual: boolean): Promise<UpdateState> {
    // One request at a time. A second caller shares the running check, except that a manual click must still get
    // its own result (errors are reported, a hidden version is shown again), so it waits for an automatic one first.
    while (this.inflight && manual && !this.inflight.manual) await this.inflight.promise.catch(() => undefined);
    if (!this.inflight) {
      const promise = this.execute(manual).finally(() => {
        this.inflight = null;
      });
      this.inflight = { manual, promise };
    }
    return this.inflight.promise;
  }

  private async execute(manual: boolean): Promise<UpdateState> {
    const outcome = await this.fetchLatest();
    if (outcome.kind === 'failed') {
      this.deps.log(`[updates] check failed: ${outcome.reason}`);
      if (manual && outcome.reason === 'GitHub access denied')
        return {
          status: 'error',
          message:
            'GitHub не предоставил доступ к релизу. Для закрытого проекта включите вход через Git Credential Manager и проверьте доступ аккаунта.',
        };
      return manual ? { status: 'error' } : this.state;
    }
    const next = await this.locked(async () => {
      const { updates } = await this.deps.read();
      const latest =
        outcome.kind === 'release' && isNewerVersion(outcome.release.version, this.deps.currentVersion)
          ? outcome.release
          : null;
      const stored: UpdatePreferences = {
        lastCheckedAt: this.deps.now(),
        dismissedVersion: manual && latest?.version === updates.dismissedVersion ? null : updates.dismissedVersion,
        latest,
      };
      await this.deps.write(stored);
      return stored;
    });
    return this.setState(this.visibleRelease(next));
  }

  /** The stored release as a state: only a version newer than the app and not hidden by the user. */
  private visibleRelease(updates: UpdatePreferences): UpdateState {
    const { latest, dismissedVersion } = updates;
    if (!latest || !isNewerVersion(latest.version, this.deps.currentVersion)) return NONE;
    if (dismissedVersion !== null && !isNewerVersion(latest.version, dismissedVersion)) return NONE;
    return asAvailable(latest);
  }

  private setState(next: UpdateState): UpdateState {
    const changed = JSON.stringify(next) !== JSON.stringify(this.state);
    this.state = next;
    if (changed) this.deps.onState(next);
    return next;
  }

  private async fetchLatest(): Promise<FetchOutcome> {
    try {
      const signal = AbortSignal.timeout(this.deps.timeoutMs ?? UPDATE_REQUEST_TIMEOUT_MS);
      const response = await this.deps.fetch(RELEASES_API_URL, {
        headers: {
          Accept: 'application/vnd.github+json',
          // Only the app name and version; no machine, user or installation identifiers.
          'User-Agent': `F__K-Blocks/${this.deps.currentVersion}`,
        },
        signal,
      });
      if (response.status === 404 || response.status === 401) return { kind: 'failed', reason: 'GitHub access denied' };
      if (!response.ok) return { kind: 'failed', reason: `HTTP ${response.status}` };
      const body = await response.text();
      if (body.length > UPDATE_MAX_RESPONSE_CHARS) return { kind: 'failed', reason: 'response too large' };
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        return { kind: 'failed', reason: 'invalid JSON' };
      }
      const release = parseLatestRelease(payload);
      // A draft, a pre-release or an unusable tag is "nothing to announce", not an error.
      return release ? { kind: 'release', release } : { kind: 'no-update' };
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : 'unknown error';
      return { kind: 'failed', reason };
    }
  }
}
