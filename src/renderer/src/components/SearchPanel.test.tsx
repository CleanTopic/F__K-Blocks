import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INITIAL_STATE } from '../hooks/useZapretState';
import { SearchPanel } from './SearchPanel';

describe('SearchPanel', () => {
  it('offers cancellation during preparation without inventing progress', () => {
    const html = renderToStaticMarkup(
      <SearchPanel state={INITIAL_STATE} error={null} cancelling={false} onCancel={() => {}} />,
    );
    expect(html).toContain('Подготовка');
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain('aria-label="Остановить проверку"');
    expect(html).not.toContain('disabled');
  });
  it.each(['testing', 'generating'] as const)('shows real progress and preserves the estimate during %s', (phase) => {
    const state = {
      ...INITIAL_STATE,
      phase,
      strategy: 'Проверяемый профиль',
      progress: { current: 7, total: 42 },
      detail: 'Осталось около 3 мин.',
    };
    const html = renderToStaticMarkup(
      <SearchPanel state={state} error="Ошибка остановки" cancelling onCancel={() => {}} />,
    );
    expect(html).toContain('Проверяемый профиль');
    expect(html).toContain('aria-valuenow="7"');
    expect(html).toContain('aria-valuemax="42"');
    if (phase === 'generating') expect(html).toContain('Осталось около 3 мин.');
    expect(html).toContain('role="alert"');
    expect(html).toContain('disabled');
  });
});
