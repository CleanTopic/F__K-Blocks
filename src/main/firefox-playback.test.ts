/** Optional, real-network smoke test. Never touches system proxy settings or an existing Firefox profile. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { writeHostlists } from '../engine/hostlists';
import { MAC_PROXY_PORT, macStrategies } from '../engine/macos';

// Tests may use a different port (FKB_PROXY_PORT) so they never collide with a running app.
const proxyPort = Number(process.env.FKB_PROXY_PORT ?? MAC_PROXY_PORT);
import { createMacEngineProcess } from './engine-process';
import { startYoutubePac, YOUTUBE_DOMAINS } from './youtube-pac';

const chromium = process.env.FKB_BROWSER === 'chromium';
const webkit = process.env.FKB_BROWSER === 'webkit';
const browser = webkit ? 'WebKit' : chromium ? 'Chromium' : 'Firefox';
const enabled = process.platform === 'darwin' && process.env.FKB_VIDEO_SMOKE === '1';

// Only exchange player state and timing with the local test. No remote page inspection.
function fixture(endpoint: string, video: string) {
  return `<!doctype html><meta charset="utf-8"><title>Playback test</title><div id="player"></div>
<script>
  const report = (stage, state=0, time=0, duration=0) =>
    fetch('${endpoint}', {method:'POST', body:JSON.stringify({stage, state, time, duration})});
  report('page');
  function onYouTubeIframeAPIReady() {
    report('api');
    const player = new YT.Player('player', {
      width:640, height:360, videoId:'${video}', playerVars:{origin:location.origin, playsinline:1},
      events: {
        onReady(e) {
          e.target.mute();
          e.target.playVideo();
          setInterval(() => report('sample', player.getPlayerState(),
            player.getCurrentTime(), player.getDuration()), 1000);
        },
        onError: e => report('error', e.data),
        onAutoplayBlocked: () => report('autoplay-blocked')
      }
    });
  }
</script><script onerror="report('api-failed')" src="https://www.youtube.com/iframe_api"></script>`;
}

async function checkPlayback(profile: string, pacUrl: string, video: string) {
  const page = '/' + randomUUID();
  const endpoint = page + '/sample';
  let last = 'waiting for ' + browser;
  let first = 0,
    previous = 0,
    elapsed = 0;
  let failed = false;
  const server = createServer((req, res) => {
    if (req.url === page && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixture(endpoint, video));
      return;
    }
    if (req.url !== endpoint || req.method !== 'POST') {
      res.writeHead(404).end();
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      if (raw.length < 512) raw += chunk;
    });
    req.on('end', () => {
      res.writeHead(204).end();
      try {
        const { stage, state, time, duration } = JSON.parse(raw);
        if (![state, time, duration].every(Number.isFinite)) return;
        last = JSON.stringify({ stage, state, time, duration });
        if (['error', 'autoplay-blocked', 'api-failed'].includes(stage)) failed = true;
        if (stage !== 'sample' || state !== 1 || duration < 60 || time <= 0 || time <= previous || time - previous > 3)
          first = 0;
        if (stage === 'sample' && state === 1 && time > 0 && duration >= 60) {
          first ||= time;
          elapsed = Math.max(elapsed, time - first);
        }
        previous = time;
      } catch {
        failed = true;
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No local test port');
    const url = 'http://127.0.0.1:' + addr.port + page;
    if (chromium) await writeFile(path.join(profile, 'test.pac-url'), pacUrl);
    else if (!webkit)
      await writeFile(
        path.join(profile, 'user.js'),
        [
          'user_pref("network.proxy.type",2);',
          'user_pref("network.proxy.autoconfig_url",' + JSON.stringify(pacUrl) + ');',
          'user_pref("browser.shell.checkDefaultBrowser",false);',
          'user_pref("datareporting.healthreport.uploadEnabled",false);',
          'user_pref("toolkit.telemetry.enabled",false);',
        ].join('\n'),
      );
    const child = webkit
      ? spawn(path.resolve('out/macos/video-webkit'), [url, String(proxyPort), ...YOUTUBE_DOMAINS], {
          stdio: 'ignore',
        })
      : chromium
        ? spawn(
            path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
            [path.resolve('scripts/video-chromium.cjs'), profile, url],
            { stdio: ['ignore', 'inherit', 'inherit'] },
          )
        : spawn(
            process.env.FKB_FIREFOX ?? '/Applications/Firefox.app/Contents/MacOS/firefox',
            ['--headless', '--no-remote', '--profile', profile, url],
            { stdio: 'ignore' },
          );
    let done = false;
    const closed = new Promise<void>((resolve) => {
      child.once('close', () => {
        done = true;
        resolve();
      });
      child.once('error', (e) => {
        failed = true;
        last = e.message;
      });
    });
    try {
      const deadline = Date.now() + 90000;
      while (!done && !failed && elapsed < 30 && Date.now() < deadline) await sleep(250);
      console.log(browser, video, 'longest playback (s)', elapsed, 'last event', last);
      expect(elapsed, last).toBeGreaterThanOrEqual(30);
    } finally {
      if (!done) child.kill('SIGTERM');
      await Promise.race([closed, sleep(4000)]);
      if (!done) {
        child.kill('SIGKILL');
        await closed;
      }
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

it.skipIf(!enabled)(
  `plays YouTube for 30 seconds in a clean ${browser} profile through the local proxy`,
  async () => {
    const strategy = process.env.FKB_PROFILE ?? macStrategies()[0].id;
    const video = process.env.FKB_VIDEO ?? 'M7lc1UVf-VE';
    if (!/^[a-zA-Z0-9_-]{11}$/.test(video)) throw new Error('Invalid video id');
    const root = await mkdtemp(path.join(tmpdir(), 'fkb-video-'));
    try {
      const hosts = await writeHostlists(root, {
        tlsDomains: [...YOUTUBE_DOMAINS],
        quicDomains: [...YOUTUBE_DOMAINS],
        excludeDomains: [],
      });
      const engine = createMacEngineProcess(path.resolve('resources/macos'), () => hosts, proxyPort);
      try {
        await engine.start(strategy, new AbortController().signal);
        const pac = await startYoutubePac([], proxyPort);
        try {
          console.log('Profile', strategy);
          await checkPlayback(await mkdtemp(path.join(root, 'profile-')), pac.url, video);
        } finally {
          await pac.close();
        }
      } finally {
        await engine.dispose();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  110000,
);
