import { describe, expect, it } from 'vitest';
import { createElevatedEngine } from './elevated-engine';

describe('elevated engine fail-closed boundary', () => {
  it('does not claim to run when the helper is unavailable', async () => {
    const engine = createElevatedEngine('C:\\untrusted', ['untrusted']);
    await expect(engine.start('untrusted', new AbortController().signal)).rejects.toThrow('пока недоступен');
    expect(engine.isRunning()).toBe(false);
    await engine.stop();
    await engine.dispose();
    await expect(engine.start('anything', new AbortController().signal)).rejects.toThrow('уже завершено');
  });
  it('reports cancellation without attempting elevation', async () => {
    const engine = createElevatedEngine('', []);
    const abort = new AbortController();
    abort.abort();
    await expect(engine.start('anything', abort.signal)).rejects.toThrow('отменён');
    expect(engine.isRunning()).toBe(false);
  });
});
