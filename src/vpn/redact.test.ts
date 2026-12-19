import { describe, expect, it } from 'vitest';
import { redactSecrets } from './redact';

describe('redactSecrets', () => {
  it('removes UUIDs, key-like strings and keyed values', () => {
    const line =
      'ERROR vless 3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f key Zk3tQ0wXb1v9mN7sRpL2dHfYcA8uEoJ5gT4iKxVnW_M PrivateKey = aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5lM7oP9s=';
    const out = redactSecrets(line);
    expect(out).not.toMatch(/3f1c2a7e|Zk3tQ0|aB3dE5/);
    expect(out).toContain('ERROR vless');
  });

  it('removes known literal secrets, even short ones', () => {
    expect(redactSecrets('short id 6ba85179 seen', ['6ba85179'])).toBe('short id *** seen');
    expect(redactSecrets('ab is fine', ['ab'])).toBe('ab is fine');
  });

  it('keeps ordinary lines intact', () => {
    const line = 'WARN dns: exchange failed for example.com: i/o timeout';
    expect(redactSecrets(line)).toBe(line);
  });
});
