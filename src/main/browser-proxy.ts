import { spawn, type ChildProcess } from 'node:child_process';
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
  crashed:
    'Модуль настройки сети завершился неожиданно. Правило YouTube отключено, настройки прокси возвращены. Подключите браузеры заново.',
};

/** The helper keeps the original PAC fields here while its rule is active (see native/macos/BrowserProxy.swift). */
const LEASE_FILE = 'browser-proxy.json';
/** The helper gets this long to restore settings after stdin closes (macOS may show an authorization dialog). */
const STOP_KILL_AFTER_MS = 20_000;
const RESTORE_TIMEOUT_MS = 60_000;

interface Run {
  stop: boolean;
  child?: ChildProcess;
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

  async connect(exclusions: readonly string[], manual = false, domains: readonly string[] = []) {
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
      pac = await startYoutubePac(exclusions, undefined, domains);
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
      let reported = false;
      // The PAC address contains a secret path: pass it on stdin, never in argv (visible in `ps`).
      const child = spawn(executable, [], {
        cwd: this.directory,
        stdio: ['pipe', 'pipe', 'ignore'],
        shell: false,
      });
      run.child = child;
      run.finish = () => child.stdin.end();
      child.stdin.on('error', () => {
        /* exit is reported by close */
      });
      child.stdin.write(pac.url + '\n');
      const lines = createInterface({ input: child.stdout });
      const code = await new Promise<number | null>((resolve) => {
        child.once('error', () => {
          failure = 'missing';
        });
        child.once('close', resolve);
        lines.on('line', (line) => {
          if (/^(AUTH|LOCK|PREFS|CREATE|SET|COMMIT|APPLY) -?\d+$/.test(line)) console.warn('browser-proxy', line);
          if (line.startsWith('ERROR ')) {
            failure = line.slice(6);
            reported = true;
          }
          if (line === 'READY' && !run.stop)
            this.publish(
              'on',
              'Правило включено для выбранных сервисов. Обновите вкладки в браузерах. Если обход остановится, правило отключится, а сервисы будут открываться напрямую, без обхода.',
            );
        });
      });
      // No ERROR line means the helper vanished (killed or crashed) and may have left the system PAC enabled.
      if (!run.stop && !reported) failure = (await this.rollBackLeftover(executable)) ? 'crashed' : 'restore';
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

  /**
   * The helper left without being asked (killed, crashed). If it still holds its lease file the system PAC
   * may still be enabled, so run the same unchanged helper once more to roll the settings back.
   * Returns true when the unexpected exit was handled without a restoration error to report.
   */
  private async rollBackLeftover(executable: string): Promise<boolean> {
    const lease = await lstat(join(this.directory, LEASE_FILE)).then(
      () => true,
      () => false,
    );
    if (!lease) return true;
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(executable, ['--restore'], { cwd: this.directory, stdio: 'ignore', shell: false });
      const timer = setTimeout(() => child.kill('SIGKILL'), RESTORE_TIMEOUT_MS);
      child.once('error', () => resolve(null));
      child.once('close', (exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
    });
    return code === 0;
  }

  /** `killAfterMs` bounds how long a stuck helper can delay quitting; the next start rolls its lease back. */
  async stop(killAfterMs = STOP_KILL_AFTER_MS) {
    const run = this.run;
    if (!run) return;
    if (!run.stop) {
      run.stop = true;
      this.publish('stopping', this.state.pacUrl ? 'Закрываем адрес PAC…' : 'Восстанавливаем настройки сети…');
      run.finish?.();
      const child = run.child;
      if (child) {
        const timer = setTimeout(() => child.kill('SIGKILL'), killAfterMs);
        timer.unref();
        void run.closed.finally(() => clearTimeout(timer));
      }
    }
    await run.closed;
  }
}
