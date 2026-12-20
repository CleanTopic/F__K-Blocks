import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { InstalledTiles, programTiles } from './InstalledTiles';

describe('installed programs in sandbox', () => {
  const manual = 'C:\\Portable\\Player.exe';
  const chat = { name: 'Чат', path: 'D:\\Apps\\Chat.exe', icon: 'data:image/png;base64,abc' };
  const editor = { name: 'Editor', path: 'D:\\Tools\\Edit.exe', icon: null };

  it('keeps manual entries and puts selections first without duplicating case variants', () => {
    const saved = chat.path.toLowerCase();
    expect(programTiles([manual, saved], [editor, chat], '')).toEqual([
      { name: 'Player.exe', path: manual, icon: null, selected: true },
      { ...chat, path: saved, selected: true },
      { ...editor, selected: false },
    ]);
  });

  it('searches names and paths in both lists', () => {
    const matches = (query: string) => programTiles([manual], [chat, editor], query).map((tile) => tile.name);
    expect(matches(' чАТ ')).toEqual(['Чат']);
    expect(matches('TOOLS')).toEqual(['Editor']);
    expect(matches('portable')).toEqual(['Player.exe']);
    expect(matches('чат apps')).toEqual(['Чат']);
    expect(matches('"D:/Tools/Edit.exe"')).toEqual(['Editor']);
    expect(matches('nothing')).toEqual([]);
  });

  it('offers the manual picker and shows existing selections before discovery completes', () => {
    const html = renderToStaticMarkup(<InstalledTiles apps={[manual]} busy={false} exec={vi.fn()} />);
    expect(html).toContain('Добавить программу');
    expect(html).toContain('Развернуть список');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Player.exe');
    expect(html).toContain('type="search"');
    expect(html).toContain('Брандмауэр');
  });
});
