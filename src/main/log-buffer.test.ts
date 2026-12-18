import { describe, expect, it, vi } from 'vitest';
import { LogBuffer } from './log-buffer';

describe('LogBuffer', () => {
  it('splits chunks into lines, joins partial lines per source and handles CRLF', () => {
    const log = new LogBuffer();
    log.write('stdout', 'one\r\ntw');
    log.write('stderr', 'err\n');
    log.write('stdout', 'o\nthree');
    expect(log.snapshot()).toEqual(['one', 'err', 'two']);
    log.flush();
    expect(log.snapshot()).toEqual(['one', 'err', 'two', 'three']);
  });
  it('keeps only the newest lines', () => {
    const log = new LogBuffer({ maxLines: 3 });
    log.write('stdout', 'a\nb\nc\nd\ne\n');
    expect(log.snapshot()).toEqual(['c', 'd', 'e']);
  });
  it('truncates long lines, strips control characters and skips blanks', () => {
    const log = new LogBuffer({ maxLineLength: 16 });
    log.write('stdout', `${'x'.repeat(40)}\n\n\u001b[31mred\u0007\n`);
    expect(log.snapshot()).toEqual([`${'x'.repeat(16)}…`, ' [31mred']);
  });
  it('bounds an endless unterminated line', () => {
    const log = new LogBuffer({ maxLineLength: 16 });
    for (let i = 0; i < 10; i++) log.write('stdout', 'y'.repeat(10));
    expect(log.snapshot().every((line) => line.length <= 17)).toBe(true);
  });
  it('notifies listeners and survives a throwing listener', () => {
    const log = new LogBuffer();
    const seen = vi.fn();
    log.onLine(() => {
      throw new Error('boom');
    });
    const off = log.onLine(seen);
    log.note('first');
    off();
    log.note('second');
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith('first');
  });
});
