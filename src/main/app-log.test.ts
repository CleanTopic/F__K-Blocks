import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AppLog } from './app-log';

const at = () => new Date('2026-12-19T10:00:00.000Z');

describe('AppLog', () => {
  it('stamps every line, keeps the newest ones and writes the file', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fkb-log-'));
    const file = path.join(dir, 'app.log');
    const log = new AppLog(file, 3, at);
    log.write('a\nb');
    log.write('c');
    log.write('d');
    expect(log.text()).toBe(['b', 'c', 'd'].map((line) => `2026-12-19T10:00:00.000Z ${line}`).join('\n'));
    await log.flush();
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(4);
  });

  it('moves an oversized file aside on rotate', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'fkb-log-'));
    const file = path.join(dir, 'app.log');
    await writeFile(file, 'x'.repeat(100));
    await new AppLog(file, 10, at).rotate(50);
    expect(await readFile(`${file}.old`, 'utf8')).toHaveLength(100);
  });

  it('works without a file', () => {
    const log = new AppLog(null, 5, at);
    log.write('only memory');
    expect(log.size).toBe(1);
  });
});
