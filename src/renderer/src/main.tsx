import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Check, ChevronDown, Minus, Power, Square, X } from 'lucide-react';
import type { InspectionReport } from '../../shared/contracts';
import './style.css';

type Phase = 'off' | 'checking' | 'testing' | 'on' | 'stopping' | 'error';
type Probe = { service: string; target: string; protocol: string; ok: boolean; latencyMs: number | null; detail: string };
type State = { phase: Phase; enabled: boolean; detail: string; strategy: string | null; progress: { current: number; total: number } | null; report: InspectionReport | null; results: Probe[] };
type Api = { getState(): Promise<State>; setEnabled(value: boolean): Promise<State>; onState(listener: (state: State) => void): () => void; minimize(): Promise<void>; toggleMaximize(): Promise<boolean>; close(): Promise<void> };
const initial: State = { phase: 'checking', enabled: false, detail: 'Получаем состояние приложения', strategy: null, progress: null, report: null, results: [] };
const labels: Record<Phase, string> = { off: 'Выключено', checking: 'Подготовка', testing: 'Подбираем стратегию', on: 'Включено', stopping: 'Останавливаем', error: 'Не удалось включить' };
function App() {
  const [state, setState] = useState<State>(initial);
  const [commandError, setCommandError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const api = window.zapret as unknown as Api;
  useEffect(() => {
    if (!api?.getState || !api.onState) { setState({ ...initial, phase: 'error', detail: 'Служба приложения недоступна. Перезапустите приложение.' }); return; }
    let active = true, received = false;
    const unsubscribe = api.onState(value => { received = true; if (active) setState(value); });
    void api.getState().then(value => { if (active && !received) setState(value); }).catch(() => { if (active && !received) setState({ ...initial, phase: 'error', detail: 'Не удалось получить состояние приложения.' }); });
    return () => { active = false; unsubscribe(); };
  }, [api]);
  const checking = state.phase === 'checking' || state.phase === 'testing';
  const canCancel = checking || state.phase === 'on' || state.enabled;
  const action = state.phase === 'stopping' ? 'Остановка…' : checking ? 'Остановить проверку' : state.phase === 'on' ? 'Выключить' : 'Включить';
  const toggle = async () => {
    if (pending || state.phase === 'stopping' || !api?.setEnabled) return;
    setPending(true); setCommandError(null);
    try { setState(await api.setEnabled(!canCancel)); }
    catch (error) { setCommandError(error instanceof Error ? error.message : 'Не удалось выполнить действие.'); }
    finally { setPending(false); }
  };
  const command = async (fn: () => Promise<unknown>) => { try { await fn(); } catch { setCommandError('Не удалось выполнить действие окна.'); } };
  const resultsFor = (name: string) => state.results.filter(item => `${item.service} ${item.target}`.toLowerCase().includes(name));
  const service = (name: string, label: string) => {
    const results = resultsFor(name);
    const good = results.length > 0 && results.every(item => item.ok);
    const status = !results.length ? 'Ожидает проверки' : good ? 'Доступен' : 'Есть ошибки';
    return <div className="service-row"><div className="service-name"><span className={`service-dot ${results.length ? good ? 'success' : 'failure' : ''}`}/><span>{label}</span></div><span className={`service-status ${results.length ? good ? 'success-text' : 'failure-text' : ''}`}>{status}</span></div>;
  };
  const progress = state.progress && state.progress.total > 0 ? Math.max(0, Math.min(100, 100 * state.progress.current / state.progress.total)) : null;
  return <div className="app-shell">
    <header className="titlebar"><div className="titlebar-title">F__K Blocks <span> / </span> Состояние</div><div className="window-controls">
      <button aria-label="Свернуть" title="Свернуть" onClick={() => void command(() => api.minimize())}><Minus size={16}/></button>
      <button aria-label={maximized ? 'Восстановить окно' : 'Развернуть окно'} title={maximized ? 'Восстановить' : 'Развернуть'} onClick={() => void command(async () => setMaximized(await api.toggleMaximize()))}><Square size={13}/></button>
      <button className="close" aria-label="Закрыть" title="Закрыть" onClick={() => void command(() => api.close())}><X size={17}/></button>
    </div></header>
    <div className="workspace"><aside className="sidebar"><div className="brand"><svg viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M4 5h24v7H12v4h12v7H12v4H4z"/></svg><span>F__K <b>Blocks</b></span></div><div className="sidebar-label">ПРИЛОЖЕНИЕ</div><div className="nav-active"><Activity size={17}/> Состояние</div><div className="sidebar-foot">Автоматическая настройка<br/><span>для Windows</span></div></aside>
    <main className="main"><div className="content"><div className="heading"><div><div className="eyebrow">ВАШЕ СОЕДИНЕНИЕ</div><h1>Состояние</h1><p>Управление и проверка доступности</p></div><div className="heading-mark">F / B <span>01</span></div></div>
      <section className={`control-panel ${state.phase}`} aria-labelledby="status-title"><div className="control-copy"><div className="overline"><span className="status-dot"/> {checking ? 'АВТОНАСТРОЙКА' : 'ЗАЩИТА СОЕДИНЕНИЯ'}</div><h2 id="status-title" role="status" aria-live="polite">{labels[state.phase]}</h2><p>{commandError || state.detail || (state.phase === 'off' ? 'Нажмите кнопку, чтобы запустить проверку.' : 'Ожидание результата.')}</p>
        {state.progress && <div className="progress-block"><div className="progress-caption"><span>Проверка стратегий</span><span>{state.progress.current} / {state.progress.total}</span></div><div className="progress-track" role="progressbar" aria-label="Проверка стратегий" aria-valuemin={0} aria-valuemax={state.progress.total} aria-valuenow={state.progress.current}><span style={{width: `${progress ?? 0}%`}}/></div></div>}
        <div className="strategy"><span>СТРАТЕГИЯ</span><strong>{state.strategy || 'Пока не определена'}</strong></div></div>
        <div className="power-area"><button className="power-button" aria-label={action} title={action} disabled={pending || state.phase === 'stopping'} onClick={() => void toggle()}><Power aria-hidden="true" size={38} strokeWidth={1.7}/></button><span>{pending ? 'Подождите…' : action}</span></div>
      </section>
      <section className="results"><div className="section-head"><div><div className="eyebrow">РЕЗУЛЬТАТЫ</div><h2>Доступность сервисов</h2></div><span className="section-caption">Последняя проверка</span></div><div className="service-list">{service('discord', 'Discord')}{service('youtube', 'YouTube')}</div><p className="result-note">Статус основан на результатах проверки, а не только на наличии файлов.</p></section>
      <details className="details"><summary>Подробнее о проверке <ChevronDown size={16}/></summary><div className="detail-body">{state.results.length ? state.results.map((r, i) => <div className="probe" key={`${r.target}-${r.protocol}-${i}`}><span>{r.target} · {r.protocol}</span><span>{r.ok ? <><Check size={14}/> Успешно{r.latencyMs != null ? ` · ${r.latencyMs} мс` : ''}</> : r.detail || 'Ошибка'}</span></div>) : <p>Результатов пока нет.</p>}{state.report && <p>Файлы встроенного комплекта: {state.report.status === 'ready' ? 'проверены' : 'требуют внимания'}.</p>}</div></details>
      <footer>F__K Blocks <span>·</span> Локальное приложение для Windows</footer>
    </div></main></div></div>;
}
createRoot(document.getElementById('root')!).render(<App/>);
