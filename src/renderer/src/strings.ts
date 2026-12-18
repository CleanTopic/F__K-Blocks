/** All user-facing texts of the renderer (Russian). No i18n library: a plain module. */
import type { ZapretPhase } from '../../shared/contracts';

export const strings = {
  appName: 'F__K Blocks',
  documentTitle: 'F__K Blocks · Состояние',

  titleBar: {
    section: 'Состояние',
    minimize: 'Свернуть',
    maximize: 'Развернуть',
    maximizeAria: 'Развернуть окно',
    restore: 'Восстановить',
    restoreAria: 'Восстановить окно',
    close: 'Закрыть',
  },

  sidebar: {
    brandBold: 'Blocks',
    sectionLabel: 'ПРИЛОЖЕНИЕ',
    navStatus: 'Состояние',
    footLine1: 'Автоматическая настройка',
    footLine2: 'для Windows',
  },

  heading: {
    eyebrow: 'ВАШЕ СОЕДИНЕНИЕ',
    title: 'Состояние',
    subtitle: 'Управление и проверка доступности',
    mark: 'F / B',
    markIndex: '01',
  },

  phase: {
    off: 'Выключено',
    checking: 'Подготовка',
    testing: 'Подбираем стратегию',
    on: 'Включено',
    stopping: 'Останавливаем',
    error: 'Не удалось включить',
  } satisfies Record<ZapretPhase, string>,

  panel: {
    overlineAuto: 'АВТОНАСТРОЙКА',
    overlineProtection: 'ЗАЩИТА СОЕДИНЕНИЯ',
    hintOff: 'Нажмите кнопку, чтобы запустить проверку.',
    hintWaiting: 'Ожидание результата.',
    strategyLabel: 'СТРАТЕГИЯ',
    strategyUnknown: 'Пока не определена',
  },

  progress: {
    caption: 'Проверка стратегий',
  },

  power: {
    stopping: 'Остановка…',
    cancelCheck: 'Остановить проверку',
    turnOff: 'Выключить',
    turnOn: 'Включить',
    pending: 'Подождите…',
  },

  results: {
    eyebrow: 'РЕЗУЛЬТАТЫ',
    title: 'Доступность сервисов',
    caption: 'Последняя проверка',
    note: 'Статус основан на результатах проверки, а не только на наличии файлов.',
    waiting: 'Ожидает проверки',
    available: 'Доступен',
    hasErrors: 'Есть ошибки',
  },

  details: {
    summary: 'Подробнее о проверке',
    empty: 'Результатов пока нет.',
    success: 'Успешно',
    failureFallback: 'Ошибка',
    latency: (ms: number) => `${ms} мс`,
    bundle: (ready: boolean) => `Файлы встроенного комплекта: ${ready ? 'проверены' : 'требуют внимания'}.`,
  },

  footer: {
    text: 'Локальное приложение для Windows',
  },

  errors: {
    initialDetail: 'Получаем состояние приложения',
    apiUnavailable: 'Служба приложения недоступна. Перезапустите приложение.',
    stateFailed: 'Не удалось получить состояние приложения.',
    actionFailed: 'Не удалось выполнить действие.',
    windowActionFailed: 'Не удалось выполнить действие окна.',
  },
} as const;
