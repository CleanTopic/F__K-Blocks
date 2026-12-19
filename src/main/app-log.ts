import { appendFile, rename, stat } from 'node:fs/promises';

/**
 * The application journal: a bounded in-memory list of timestamped lines plus a file next to the settings, so a user
 * can send it when something does not work. In a packaged Windows app `console` goes nowhere, so this is the only trace.
 */
export class AppLog {
  private readonly lines: string[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(
    /** Journal file; null keeps the journal in memory only. */
    readonly file: string | null,
    private readonly maxLines = 4000,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Keeps the previous run's file as `<file>.old` when it grew past `maxBytes`; call once at start. */
  async rotate(maxBytes = 1_000_000): Promise<void> {
    if (!this.file) return;
    try {
      if ((await stat(this.file)).size > maxBytes) await rename(this.file, `${this.file}.old`);
    } catch {
      /* no file yet or not writable: the journal then stays in memory */
    }
  }

  write(message: string): void {
    const stamp = this.now().toISOString();
    const added = message
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => `${stamp} ${line}`);
    if (!added.length) return;
    this.lines.push(...added);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    const { file } = this;
    if (file) {
      const chunk = `${added.join('\n')}\n`;
      this.queue = this.queue.then(() => appendFile(file, chunk).catch(() => undefined));
    }
  }

  text(): string {
    return this.lines.join('\n');
  }

  get size(): number {
    return this.lines.length;
  }

  /** Resolves when everything written so far reached the file. */
  flush(): Promise<void> {
    return this.queue;
  }
}

export interface LogHeaderInfo {
  version: string;
  platform: string;
  osRelease: string;
  electron: string;
  node: string;
  elevated: boolean | null;
  autoSearch: string;
}

/** What a person reading a pasted journal needs first: which build, which system, which mode. */
export function logHeader(info: LogHeaderInfo, at: Date = new Date()): string {
  return [
    `F__K Blocks ${info.version} · журнал ${at.toISOString()}`,
    `Система: ${info.platform} ${info.osRelease} · Electron ${info.electron} · Node ${info.node}`,
    `Права администратора: ${info.elevated === null ? 'не определены' : info.elevated ? 'да' : 'нет'} · автоподбор: ${info.autoSearch}`,
    '---',
  ].join('\n');
}
