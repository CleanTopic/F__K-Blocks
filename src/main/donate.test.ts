import { describe, expect, it, vi } from 'vitest';
import { openDonate } from './donate';

const links = { boosty: 'https://boosty.to/a', donationAlerts: '' };

describe('openDonate', () => {
  it('opens the configured link', async () => {
    const open = vi.fn(async () => {});
    expect(await openDonate('boosty', open, links)).toBe(true);
    expect(open).toHaveBeenCalledWith('https://boosty.to/a');
  });

  it('rejects unknown ids, URLs and empty links without opening anything', async () => {
    const open = vi.fn(async () => {});
    for (const id of ['evil', 'https://evil.com', 'donationAlerts', 7, null, {}]) {
      expect(await openDonate(id, open, links)).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
  });
});
