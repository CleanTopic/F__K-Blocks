import { describe, expect, it } from 'vitest';
import { appFileName, normalizeAppPath, parseVpnSettings, withApp, withoutApp } from './vpn';

describe('normalizeAppPath', () => {
  it('accepts a local .exe path, normalises slashes and the drive letter', () => {
    expect(normalizeAppPath('c:/Program Files/App/app.exe')).toEqual({
      ok: true,
      path: 'C:\\Program Files\\App\\app.exe',
    });
    expect(normalizeAppPath('  D:\\Games\\Game.EXE ')).toEqual({ ok: true, path: 'D:\\Games\\Game.EXE' });
  });

  const bad = [
    42,
    '',
    'app.exe',
    'C:app.exe',
    '\\\\server\\share\\app.exe',
    '\\\\?\\C:\\app.exe',
    'C:\\apps\\..\\evil.exe',
    'C:\\apps\\.\\evil.exe',
    'C:\\apps\\\\evil.exe',
    'C:\\apps\\evil.exe.',
    'C:\\apps\\evil.txt',
    'C:\\apps\\*.exe',
    'C:\\apps\\a?.exe',
    'C:\\apps\\a".exe',
    'C:\\apps\\a|b.exe',
    'C:\\apps\\a.exe\nC:\\b.exe',
    'C:\\apps\\a.exe\0',
    'C:\\apps\\file:stream.exe',
    `C:\\${'a'.repeat(300)}.exe`,
  ];
  it.each(bad)('rejects %j', (input) => {
    expect(normalizeAppPath(input).ok).toBe(false);
  });
});

describe('app list helpers', () => {
  it('compares case-insensitively', () => {
    expect(withApp(['C:\\A.exe'], 'c:\\a.EXE')).toEqual(['C:\\A.exe']);
    expect(withApp(['C:\\A.exe'], 'C:\\B.exe')).toEqual(['C:\\A.exe', 'C:\\B.exe']);
    expect(withoutApp(['C:\\A.exe', 'C:\\B.exe'], 'c:\\a.exe')).toEqual(['C:\\B.exe']);
    expect(appFileName('C:\\Games\\Game.exe')).toBe('Game.exe');
  });
});

describe('parseVpnSettings routing fields', () => {
  it('defaults old files to the previous behaviour with the kill switch armed for the selected mode', () => {
    expect(parseVpnSettings({ experimental: true })).toMatchObject({
      routingMode: 'all',
      selectedApps: [],
      killSwitch: true,
    });
  });

  it('keeps valid values and drops invalid ones', () => {
    const parsed = parseVpnSettings({
      routingMode: 'selected',
      killSwitch: false,
      selectedApps: ['C:\\Apps\\Chat.exe', 'C:\\a\\..\\b.exe', 'c:\\apps\\chat.EXE', 7],
      blockedApps: ['C:\\Tools\\Spy.exe'],
    });
    expect(parsed).toMatchObject({ routingMode: 'selected', killSwitch: false, selectedApps: ['C:\\Apps\\Chat.exe'] });
    expect(parseVpnSettings({ routingMode: 'both', killSwitch: 'yes' })).toMatchObject({
      routingMode: 'all',
      killSwitch: true,
    });
  });

  it('keeps a program that is both selected and blocked only in the block list', () => {
    const parsed = parseVpnSettings({ selectedApps: ['C:\\a.exe', 'C:\\b.exe'], blockedApps: ['c:\\A.EXE'] });
    expect(parsed.selectedApps).toEqual(['C:\\b.exe']);
    expect(parsed.blockedApps).toEqual(['C:\\A.EXE']);
  });
});
