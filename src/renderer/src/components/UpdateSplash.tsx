import { useEffect, useState } from 'react';
import './UpdateSplash.css';

const checkingLines = [
  'Кот проверяет, что там в коробке.',
  'Пакеты шуршат. Кот одобряет.',
  'Обновление вам, коробку коту.',
  'Сверяем версию по отпечатку лапы.',
  'Кот уже примерил крышку.',
  'Усы в порядке. Сверяем версии.',
];

const installingLines = [
  'Кот встречает посылку.',
  'Каждый байт проходит усатый контроль.',
  'Коробка уже забронирована.',
  'Скотч побеждён. Кот тоже немного.',
  'Пакеты шуршат как надо.',
  'Курьер получил пять лап из пяти.',
  'Собираем байты, укатившиеся под диван.',
  'Кот на месте. Мышь под наблюдением.',
];

export function UpdateSplash({ installing }: { installing: boolean }) {
  const lines = installing ? installingLines : checkingLines;
  const [index, setIndex] = useState(() => Math.floor(Math.random() * lines.length));
  useEffect(() => {
    const timer = setInterval(() => setIndex((n) => n + 1), 1550);
    return () => clearInterval(timer);
  }, []);
  return (
    <main className="update-splash">
      <svg className="update-orbit" viewBox="0 0 160 160" aria-hidden="true">
        <g fill="none" stroke="currentColor">
          <circle cx="80" cy="80" r="72" strokeOpacity=".24" strokeDasharray="2 5.54" strokeWidth="3" />
          <circle
            className="update-arc"
            cx="80"
            cy="80"
            r="72"
            strokeDasharray="92 361"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <g strokeWidth="3" strokeLinejoin="round" strokeLinecap="round">
            <path d="M47 86 53 46 68 58Q80 54 92 58L107 46 113 86" fill="var(--surface)" />
            <path d="M68 71v3m24-3v3m-14 3h4l-2 2zM55 77l-15-4m15 9H39m66-5 15-4m-15 9h16" />
            <path d="M45 87h70v30H45z" fill="currentColor" />
            <path d="M45 87h70l9 11H36z" fill="var(--raised)" />
            <path d="M75 105h10" stroke="var(--accent-ink)" />
          </g>
        </g>
      </svg>
      <h1 aria-live="polite">{installing ? 'Устанавливаем обновление' : 'Проверяем обновления'}</h1>
      <p aria-hidden="true">{lines[index % lines.length]}</p>
    </main>
  );
}
