/** Bounded in-memory line log for engine diagnostics. Old lines are dropped first. */
export interface LogBufferOptions {
  /** Maximum number of retained lines. */
  consume?: (line: string) => boolean;
  maxLines?: number;
  /** Maximum length of one retained line; the rest is cut. */
  maxLineLength?: number;
}

// Control characters are exactly what is being stripped here.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

export class LogBuffer {
  private readonly maxLines: number;
  private readonly maxLineLength: number;
  private readonly lines: string[] = [];
  private readonly partial = new Map<string, string>();
  private readonly listeners = new Set<(line: string) => void>();

  constructor(private readonly options: LogBufferOptions = {}) {
    this.maxLines = Math.max(1, options.maxLines ?? 500);
    this.maxLineLength = Math.max(16, options.maxLineLength ?? 2000);
  }

  /** Feeds a raw chunk from a stream; `source` keeps stdout/stderr partial lines apart. */
  write(source: string, chunk: string | Buffer): void {
    const text = (this.partial.get(source) ?? '') + (typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
    const parts = text.split(/\r\n|\n|\r/);
    let rest = parts.pop() ?? '';
    for (const line of parts) this.push(line);
    // A never-terminated line must not grow without bound.
    if (rest.length > this.maxLineLength) {
      this.push(rest);
      rest = '';
    }
    this.partial.set(source, rest);
  }

  /** Flushes unterminated trailing output, e.g. after the process exited. */
  flush(): void {
    for (const [source, rest] of this.partial) {
      if (rest) this.push(rest);
      this.partial.set(source, '');
    }
  }

  /** Adds an application-generated line (not engine output). */
  note(line: string): void {
    this.push(line);
  }

  snapshot(): string[] {
    return [...this.lines];
  }

  onLine(listener: (line: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private push(raw: string): void {
    let line = raw.replace(CONTROL, ' ').trimEnd();
    if (!line || this.options.consume?.(line)) return;
    if (line.length > this.maxLineLength) line = `${line.slice(0, this.maxLineLength)}…`;
    this.lines.push(line);
    if (this.lines.length > this.maxLines) this.lines.splice(0, this.lines.length - this.maxLines);
    for (const listener of this.listeners) {
      try {
        listener(line);
      } catch {
        /* diagnostics listeners must not break the engine */
      }
    }
  }
}
