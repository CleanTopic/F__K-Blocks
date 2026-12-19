import { Square } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ZapretState } from '../../../shared/contracts';
import { strings } from '../strings';
import { StrategyProgress } from './StrategyProgress';
import './SearchPanel.css';

const phrases = [
  'Самолётик на взлёте. Пристегните кота.',
  'Просим убрать лапки с клавиатуры.',
  'За бортом облачно. В основном из-за серверов.',
  'Наш пилот сложил этот самолёт сам.',
  'Бортовое меню сегодня состоит из печенек.',
  'Сверяем курс. Голубь уверяет, что знает дорогу.',
  'У окна свободно. Кот ушёл за печеньем.',
  'Встречный ветер слегка помял инструкцию.',
  'Полетели чуть правее. Там меньше понедельника.',
  'Чай на борту есть. Чашки тоже бумажные.',
  'Запасной аэродром — соседний письменный стол.',
  'Кот вернулся. Теперь он второй пилот.',
];

function SearchRadar() {
  return (
    <svg className="search-radar" viewBox="0 0 240 240" aria-hidden="true">
      <g fill="none" stroke="currentColor">
        <g opacity=".23">
          {[32, 58, 84, 108].map((r) => (
            <circle key={r} cx="120" cy="120" r={r} />
          ))}
          <path d="M5 120H235M120 5V235M44 44L196 196M44 196L196 44" />
        </g>
        <circle cx="120" cy="120" r="112" strokeDasharray="1 9.05" strokeWidth="4" opacity=".45" />
        <g className="search-sweep">
          {Array.from({ length: 24 }, (_, i) => (
            <path
              key={i}
              d="M120 120L120 12A108 108 0 0 1 126 12.17Z"
              transform={`rotate(${-3 * i} 120 120)`}
              fill="currentColor"
              stroke="none"
              opacity={0.28 - i * 0.011}
            />
          ))}
          <path d="M120 120V12" strokeWidth="1.5" />
        </g>
        <path
          d="M32 177C65 138 119 191 93 197S53 152 116 127"
          strokeDasharray="4 5"
          strokeLinecap="round"
          strokeWidth="2"
        />
      </g>
      {[
        [60, 83],
        [183, 162],
        [149, 42],
      ].map(([x, y]) => (
        <g key={x} fill="currentColor">
          <circle cx={x} cy={y} r="8" opacity=".16" />
          <circle cx={x} cy={y} r="3" />
        </g>
      ))}
      <g className="search-plane">
        <path fill="var(--ink)" d="M76 104L170 72L141 161L116 133L98 147L102 117Z" />
        <path fill="currentColor" d="M102 117L170 72L111 125L98 147Z" />
        <path fill="var(--line-strong)" d="M111 125L118 134L98 147Z" />
      </g>
    </svg>
  );
}

interface SearchPanelProps {
  state: ZapretState;
  error: string | null;
  cancelling: boolean;
  onCancel: () => void;
}

export function SearchPanel({ state, error, cancelling, onCancel }: SearchPanelProps) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setIndex((current) => (current + 1) % phrases.length), 5000);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className="search-panel" aria-labelledby="status-title">
      <SearchRadar />
      <div className="control-copy">
        <h2 id="status-title" role="status">
          {strings.phase[state.phase]}
        </h2>
        <p key={index} className="search-phrase">
          {phrases[index]}
        </p>
        {state.strategy && <strong className="search-strategy">{state.strategy}</strong>}
        {state.progress && (
          <StrategyProgress
            progress={state.progress}
            caption={state.phase === 'generating' ? 'Проверяем вариант' : strings.progress.caption}
          />
        )}
        {state.detail && state.phase !== 'testing' && <div className="search-detail">{state.detail}</div>}
        {error && <div role="alert">{error}</div>}
        <button
          type="button"
          className="power-button search-cancel"
          aria-label={strings.power.cancelCheck}
          disabled={cancelling}
          onClick={onCancel}
        >
          <Square size={13} fill="currentColor" aria-hidden="true" />
          {cancelling ? strings.power.stopping : strings.power.cancelCheck}
        </button>
      </div>
    </section>
  );
}
