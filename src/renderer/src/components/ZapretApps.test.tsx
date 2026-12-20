import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ZapretApps } from './ZapretApps';

describe('zapret application selection', () => {
  it('starts in service mode without scanning the computer until the picker opens', () => {
    const html = renderToStaticMarkup(<ZapretApps saved={[]} save={vi.fn()} />);
    expect(html).toContain('по сервисам');
    expect(html).not.toContain('installed-grid');
    expect(html).not.toContain('type="search"');
  });
  it('shows the saved selection count without exposing paths on the main page', () => {
    const html = renderToStaticMarkup(<ZapretApps saved={['C:\\Apps\\One.exe', 'C:\\Apps\\Two.exe']} save={vi.fn()} />);
    expect(html).toContain('выбрано 2');
    expect(html).not.toContain('One.exe');
  });
});
