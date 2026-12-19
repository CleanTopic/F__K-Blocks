import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { blobArgs, FAKE_BLOB_FILES } from './blobs';

const resources = path.resolve('resources', 'zapret2');
const provenance = JSON.parse(readFileSync(path.join(resources, 'provenance.json'), 'utf8')) as {
  components: Array<{ path: string; sha256: string; size: number }>;
};

describe('fake blobs', () => {
  it('are shipped, pinned in provenance.json and unchanged', () => {
    for (const file of Object.values(FAKE_BLOB_FILES)) {
      const pinned = provenance.components.find((component) => component.path === `fake/${file}`);
      expect(pinned, file).toBeDefined();
      const bytes = readFileSync(path.join(resources, 'fake', file));
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(pinned!.sha256);
      expect(bytes.length).toBe(pinned!.size);
    }
  });

  it('keep the sizes of the payloads Flowseal uses (Google ClientHello 681 B, STUN 100 B)', () => {
    const size = (file: string) => readFileSync(path.join(resources, 'fake', file)).length;
    expect(size(FAKE_BLOB_FILES.tls_google)).toBe(681);
    expect(size(FAKE_BLOB_FILES.stun)).toBe(100);
  });

  it('become absolute --blob arguments below the root, one element each', () => {
    const root = path.resolve('resources', 'F__K Blocks Тест', 'zapret2');
    const args = blobArgs(root);
    expect(args).toHaveLength(Object.keys(FAKE_BLOB_FILES).length);
    for (const arg of args) expect(arg).toMatch(/^--blob=[a-z_]+:@/);
    expect(args).toContain(`--blob=stun:@${path.join(root, 'fake', 'stun.bin')}`);
  });
});
