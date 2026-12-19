import { spawn } from 'node:child_process';
import { copyFile, lstat, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { BrowserProxyState } from '../shared/contracts';
import { startYoutubePac } from './youtube-pac';

const messages: Record<string, string> = {
  unavailable: 'Подключитесь к Wi-Fi или Ethernet и повторите попытку.',
  denied: 'macOS не разрешила изменить прокси. Проверьте права на настройку сети.',
  busy: 'macOS уже меняет параметры сети. Повторите попытку через несколько секунд.',
  scoped:
    'macOS применила правило только к интерфейсу сети. Системный прокси не изменился. Для браузера со своей настройкой используйте адрес PAC.',
  existing: 'Уже настроен другой прокси. Его параметры сохранены без изменений.',
  changed: 'Настройки сети изменились. Подключите браузеры заново.',
  restore: 'Не удалось восстановить параметры. Проверьте автонастройку прокси в настройках сети macOS.',
  failed: 'Не удалось подключить браузеры. Проверьте настройки прокси macOS.',
  missing: 'Нет доступного модуля настройки сети. Пересоберите приложение для macOS.',
};

interface Run {
  stop: boolean;
  finish?: () => void;
  closed: Promise<void>;
  resolve: () => void;
}

/** The native helper owns the preference change only while its stdin pipe is open. */
export class BrowserProxy {
  state: BrowserProxyState = { phase: 'off', detail: '' };
  private run?: Run;
  constructor(
    private readonly helper: string,
    private readonly directory: string,
    private readonly notify: () => void,
  ) {}

  private publish(phase: BrowserProxyState['phase'], detail = '') {
    this.state = { phase, detail };
    this.notify();
  }

  async connect(exclusions: readonly string[], manual = false) {
    if (this.run) return;
    const run: Run = { stop: false, closed: Promise.resolve(), resolve: () => {} };
    run.closed = new Promise((resolve) => {
      run.resolve = resolve;
    });
    this.run = run;
    this.publish(
      'starting',
      manual ? 'Подготовка адреса PAC…' : 'macOS может запросить разрешение на настройку прокси.',
    );
    let pac: Awaited<ReturnType<typeof startYoutubePac>> | undefined;
    let staging: string | undefined;
    let failure = 'failed';
    try {
      pac = await startYoutubePac(exclusions);
      if (run.stop) return;
      if (manual) {
        const stopped = new Promise<void>((resolve) => {
          run.finish = resolve;
        });
        this.state = {
          phase: 'on',
          pacUrl: pac.url,
          detail:
            'Адрес действует до остановки. Укажите его в автонастройке прокси браузера. Перед отключением верните прежние настройки браузера.',
        };
        this.notify();
        await stopped;
        return;
      }
      failure = 'missing';
      if (!(await lstat(this.helper)).isFile()) throw new Error('helper');
      if (run.stop) return;
      // authd cannot identify an executable under some protected folders (e.g. Desktop).
      // Run an unchanged copy in a fresh private directory in Application Support.
      staging = await mkdtemp(join(this.directory, 'proxy-'));
      const executable = join(staging, 'browser-proxy');
      await copyFile(this.helper, executable);
      if (run.stop) return;
      failure = 'failed';
      const child = spawn(executable, [pac.url], {
        cwd: this.directory,
        stdio: ['pipe', 'pipe', 'ignore'],
        shell: false,
      });
      run.finish = () => child.stdin.end();
      child.stdin.on('error', () => {
        /* exit is reported by close */
      });
      const lines = createInterface({ input: child.stdout });
      const code = await new Promise<number | null>((resolve) => {
        child.once('error', () => {
          failure = 'missing';
        });
        child.once('close', resolve);
        lines.on('line', (line) => {
          if (/^(AUTH|LOCK|PREFS|CREATE|SET|COMMIT|APPLY) -?\d+$/.test(line)) console.warn('browser-proxy', line);
          if (line.startsWith('ERROR ')) failure = line.slice(6);
          if (line === 'READY' && !run.stop)
            this.publish('on', 'Правило YouTube включено. Обновите вкладки в браузерах.');
        });
      });
      if (code !== 0 || !run.stop) this.publish('error', messages[failure] ?? messages.failed);
    } catch {
      this.publish('error', messages[failure] ?? messages.failed);
    } finally {
      await pac?.close().catch(() => undefined);
      if (staging) await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.run = undefined;
      if (this.state.phase !== 'error') this.publish('off');
      run.resolve();
    }
  }

  async stop() {
    const run = this.run;
    if (!run) return;
    if (!run.stop) {
      run.stop = true;
      this.publish('stopping', this.state.pacUrl ? 'Закрываем адрес PAC…' : 'Восстанавливаем настройки сети…');
      run.finish?.();
    }
    await run.closed;
  }
}
