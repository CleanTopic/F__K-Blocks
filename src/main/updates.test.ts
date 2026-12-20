import { describe, expect, it, vi } from 'vitest';
import type { UpdateState } from '../shared/contracts';
import { defaultUpdatePreferences, type UpdatePreferences } from '../shared/settings';
import { RELEASES_API_URL, RELEASE_URL_PREFIX, UPDATE_CHECK_INTERVAL_MS } from '../shared/updates';
import { UpdateChecker, type UpdateCheckerDeps, type UpdateResponse } from './updates';

const releaseUrl = (version: string) => `${RELEASE_URL_PREFIX}tag/v${version}`;
const release = (version: string, extra: Record<string, unknown> = {}) => ({
  tag_name: `v${version}`,
  html_url: releaseUrl(version),
  draft: false,
  prerelease: false,
  body: 'Notes',
  ...extra,
});
const reply = (status: number, body: unknown): UpdateResponse => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

const NOW = 1_800_000_000_000;

function setup(options: {
  current?: string;
  checkUpdates?: boolean;
  updates?: Partial<UpdatePreferences>;
  fetch?: UpdateCheckerDeps['fetch'];
}) {
  let stored: UpdatePreferences = { ...defaultUpdatePreferences(), ...options.updates };
  const switchOn = { value: options.checkUpdates ?? true };
  const states: UpdateState[] = [];
  const fetch = vi.fn(options.fetch ?? (async () => reply(200, release('1.1.0'))));
  const openExternal = vi.fn(async () => undefined);
  const log = vi.fn();
  const clock = { now: NOW };
  const checker = new UpdateChecker({
    currentVersion: options.current ?? '1.0.0',
    fetch,
    read: async () => ({ checkUpdates: switchOn.value, updates: structuredClone(stored) }),
    write: async (next) => {
      stored = structuredClone(next);
    },
    now: () => clock.now,
    openExternal,
    log,
    onState: (state) => states.push(state),
  });
  return { checker, fetch, openExternal, log, states, clock, switchOn, stored: () => stored };
}

describe('UpdateChecker: request', () => {
  it('asks the releases API with the documented headers and a timeout, nothing personal', async () => {
    const t = setup({ current: '1.0.0' });
    await t.checker.checkNow();
    expect(t.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = t.fetch.mock.calls[0]!;
    expect(url).toBe(RELEASES_API_URL);
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'F__K-Blocks/1.0.0' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe('UpdateChecker: results', () => {
  it('announces a newer release and remembers it', async () => {
    const t = setup({});
    const state = await t.checker.checkIfDue();
    expect(state).toEqual({ status: 'available', version: '1.1.0', url: releaseUrl('1.1.0'), notes: 'Notes' });
    expect(t.states).toEqual([state]);
    expect(t.stored().lastCheckedAt).toBe(NOW);
    expect(t.stored().latest?.version).toBe('1.1.0');
  });

  it('says nothing when the release is not newer', async () => {
    const t = setup({ current: '1.1.0' });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
    expect(t.states).toEqual([]);
    expect(t.stored().lastCheckedAt).toBe(NOW);
  });

  it('ignores drafts and pre-releases', async () => {
    for (const extra of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.0.0-beta.1' }]) {
      const t = setup({ fetch: async () => reply(200, release('2.0.0', extra)) });
      expect(await t.checker.checkNow()).toEqual({ status: 'none' });
    }
  });

  it('ignores a release whose html_url points elsewhere', async () => {
    const t = setup({
      fetch: async () => reply(200, release('2.0.0', { html_url: 'https://evil.example/releases/tag/v2.0.0' })),
    });
    expect(await t.checker.checkNow()).toEqual({ status: 'none' });
    expect(t.stored().latest).toBeNull();
  });

  it('does not cache a private repository 404 as a successful check', async () => {
    const t = setup({ fetch: async () => reply(404, { message: 'Not Found' }) });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
    expect(t.stored().lastCheckedAt).toBeNull();
    expect(await t.checker.checkNow()).toMatchObject({ status: 'error', message: expect.stringContaining('GitHub') });
    expect(t.states).toEqual([]);
  });
});

describe('UpdateChecker: launch screen', () => {
  it('checks immediately even after a recent check, waits five seconds and respects dismissal', async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ updates: { lastCheckedAt: NOW, dismissedVersion: '1.1.0' } });
      const done = vi.fn();
      const launch = t.checker.checkBeforeLaunch().then(done);
      await vi.advanceTimersByTimeAsync(0);
      expect(t.fetch).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(4999);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await launch;
      expect(t.checker.getState().status).toBe('none');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips the network and delay when automatic checks are disabled', async () => {
    const t = setup({ checkUpdates: false });
    await t.checker.checkBeforeLaunch();
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('releases startup if the network never settles', async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ fetch: () => new Promise(() => {}) });
      const done = vi.fn();
      const launch = t.checker.checkBeforeLaunch().then(done);
      await vi.advanceTimersByTimeAsync(6000);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4000);
      await launch;
      expect(done).toHaveBeenCalledOnce();
      expect(t.stored().lastCheckedAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('UpdateChecker: throttle and switch', () => {
  it('does not ask GitHub again within 24 hours', async () => {
    const t = setup({ updates: { lastCheckedAt: NOW - UPDATE_CHECK_INTERVAL_MS + 60_000 } });
    await t.checker.checkIfDue();
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('asks again after 24 hours', async () => {
    const t = setup({ updates: { lastCheckedAt: NOW - UPDATE_CHECK_INTERVAL_MS } });
    await t.checker.checkIfDue();
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });

  it('treats a last check in the future (clock moved back) as expired', async () => {
    const t = setup({ updates: { lastCheckedAt: NOW + 3_600_000 } });
    await t.checker.checkIfDue();
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });

  it('does not touch the network when the switch is off, and shows nothing', async () => {
    const t = setup({
      checkUpdates: false,
      updates: { latest: { version: '1.1.0', url: releaseUrl('1.1.0') } },
    });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('keeps announcing a stored release during the throttle period (survives a restart)', async () => {
    const t = setup({
      updates: { lastCheckedAt: NOW - 1000, latest: { version: '1.1.0', url: releaseUrl('1.1.0') } },
    });
    expect(await t.checker.checkIfDue()).toMatchObject({ status: 'available', version: '1.1.0' });
    expect(t.fetch).not.toHaveBeenCalled();
  });

  it('drops a stored release once the app has been updated to it', async () => {
    const t = setup({
      current: '1.1.0',
      updates: { lastCheckedAt: NOW - 1000, latest: { version: '1.1.0', url: releaseUrl('1.1.0') } },
    });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
  });

  it('refresh() follows the switch', async () => {
    const t = setup({ updates: { latest: { version: '1.1.0', url: releaseUrl('1.1.0') } } });
    expect(await t.checker.refresh()).toMatchObject({ status: 'available' });
    t.switchOn.value = false;
    expect(await t.checker.refresh()).toEqual({ status: 'none' });
    expect(t.states.map((state) => state.status)).toEqual(['available', 'none']);
  });

  it('a manual check works even when the switch is off and the last check was just now', async () => {
    const t = setup({ checkUpdates: false, updates: { lastCheckedAt: NOW - 1000 } });
    expect(await t.checker.checkNow()).toMatchObject({ status: 'available', version: '1.1.0' });
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('UpdateChecker: hiding a version', () => {
  it('skips a dismissed version but announces a newer one', async () => {
    const t = setup({});
    await t.checker.checkIfDue();
    expect(await t.checker.dismiss()).toEqual({ status: 'none' });
    expect(t.stored().dismissedVersion).toBe('1.1.0');

    // Next day, the same release is still the latest: stays hidden.
    t.clock.now += UPDATE_CHECK_INTERVAL_MS;
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
    expect(t.fetch).toHaveBeenCalledTimes(2);

    // A newer release appears: announced again.
    t.fetch.mockImplementation(async () => reply(200, release('1.2.0')));
    t.clock.now += UPDATE_CHECK_INTERVAL_MS;
    expect(await t.checker.checkIfDue()).toMatchObject({ status: 'available', version: '1.2.0' });
  });

  it('keeps the hidden version hidden after a restart within the throttle period', async () => {
    const t = setup({
      updates: {
        lastCheckedAt: NOW - 1000,
        dismissedVersion: '1.1.0',
        latest: { version: '1.1.0', url: releaseUrl('1.1.0') },
      },
    });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
  });

  it('shows a hidden version again when the user checks manually', async () => {
    const t = setup({ updates: { dismissedVersion: '1.1.0' } });
    expect(await t.checker.checkNow()).toMatchObject({ status: 'available', version: '1.1.0' });
    expect(t.stored().dismissedVersion).toBeNull();
  });

  it('dismiss() without an announced version does nothing', async () => {
    const t = setup({});
    expect(await t.checker.dismiss()).toEqual({ status: 'none' });
    expect(t.stored().dismissedVersion).toBeNull();
  });
});

describe('UpdateChecker: errors', () => {
  const failures: Array<[string, UpdateCheckerDeps['fetch']]> = [
    ['a network error', async () => Promise.reject(new TypeError('net::ERR_INTERNET_DISCONNECTED'))],
    ['a timeout', async () => Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'))],
    ['a rate limit (403)', async () => reply(403, { message: 'API rate limit exceeded' })],
    ['a server error (503)', async () => reply(503, 'oops')],
    ['invalid JSON', async () => reply(200, '<html>captive portal</html>')],
    ['an oversized response', async () => reply(200, 'x'.repeat(1_000_000))],
    ['a failing body read', async () => ({ ok: true, status: 200, text: () => Promise.reject(new Error('reset')) })],
  ];

  it.each(failures)('an automatic check fails silently on %s', async (_label, fetch) => {
    const t = setup({ fetch });
    expect(await t.checker.checkIfDue()).toEqual({ status: 'none' });
    expect(t.states).toEqual([]);
    expect(t.log).toHaveBeenCalledTimes(1);
    // A failed check is not recorded, so the next start tries again.
    expect(t.stored().lastCheckedAt).toBeNull();
  });

  it.each(failures)('a manual check reports %s', async (_label, fetch) => {
    const t = setup({ fetch });
    expect(await t.checker.checkNow()).toEqual({ status: 'error' });
    expect(t.checker.getState()).toEqual({ status: 'none' });
    expect(t.states).toEqual([]);
  });

  it('an automatic failure keeps an already announced release', async () => {
    const t = setup({
      updates: {
        lastCheckedAt: NOW - UPDATE_CHECK_INTERVAL_MS,
        latest: { version: '1.1.0', url: releaseUrl('1.1.0') },
      },
      fetch: async () => reply(403, {}),
    });
    expect(await t.checker.checkIfDue()).toMatchObject({ status: 'available', version: '1.1.0' });
  });

  it('shares one request between concurrent checks', async () => {
    const t = setup({});
    const [a, b] = await Promise.all([t.checker.checkNow(), t.checker.checkNow()]);
    expect(a).toEqual(b);
    expect(t.fetch).toHaveBeenCalledTimes(1);
  });
});

describe('UpdateChecker: opening the release page', () => {
  it('opens exactly the announced release', async () => {
    const t = setup({});
    await t.checker.checkNow();
    expect(await t.checker.openReleasePage()).toBe(true);
    expect(t.openExternal).toHaveBeenCalledWith(releaseUrl('1.1.0'));
  });

  it('opens nothing when no update is announced', async () => {
    const t = setup({});
    expect(await t.checker.openReleasePage()).toBe(false);
    expect(t.openExternal).not.toHaveBeenCalled();
  });

  it('never opens a foreign URL, even if stored data was tampered with', async () => {
    const t = setup({
      updates: { latest: { version: '1.1.0', url: 'https://evil.example/releases/' } },
    });
    await t.checker.refresh();
    expect(t.checker.getState()).toMatchObject({ status: 'available' });
    expect(await t.checker.openReleasePage()).toBe(false);
    expect(t.openExternal).not.toHaveBeenCalled();
  });
});

describe('UpdateChecker: concurrency', () => {
  it('a manual check during a failing automatic check still reports the error', async () => {
    let calls = 0;
    const t = setup({
      fetch: async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error('offline');
      },
    });
    const automatic = t.checker.checkIfDue();
    await new Promise((resolve) => setTimeout(resolve, 1));
    const manual = t.checker.checkNow();
    expect((await automatic).status).toBe('none');
    expect(await manual).toEqual({ status: 'error' });
    expect(calls).toBe(2);
  });

  it('keeps the dismissal made while a check was finishing', async () => {
    let release_!: () => void;
    const gate = new Promise<void>((resolve) => (release_ = resolve));
    const t = setup({
      updates: { latest: { version: '1.1.0', url: releaseUrl('1.1.0'), notes: '' } as never },
      fetch: async () => {
        await gate;
        return reply(200, release('1.1.0'));
      },
    });
    await t.checker.refresh();
    expect(t.checker.getState().status).toBe('available');
    const check = t.checker.checkIfDue();
    const dismissed = t.checker.dismiss();
    release_();
    await Promise.all([check, dismissed]);
    expect(t.stored().dismissedVersion).toBe('1.1.0');
  });
});
