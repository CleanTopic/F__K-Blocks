/** All user-facing texts of the renderer (Russian). No i18n library: a plain module. */
import { MAX_CUSTOM_SERVICES, MAX_PROBED_DOMAINS_PER_SERVICE } from '../../shared/config';
import type { ZapretPhase } from '../../shared/contracts';

export const strings = {
  appName: 'F__K Blocks',
  documentTitle: (section: string) => `F__K Blocks · ${section}`,

  titleBar: {
    sections: { status: 'Состояние', services: 'Сервисы и исключения' },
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
    navLabel: 'Разделы приложения',
    navStatus: 'Состояние',
    navServices: 'Сервисы и исключения',
    footLine1: 'Автоматическая настройка',
    footLine2: 'для Windows',
  },

  heading: {
    mark: 'F / B',
    status: {
      eyebrow: 'ВАШЕ СОЕДИНЕНИЕ',
      title: 'Состояние',
      subtitle: 'Управление и проверка доступности',
      markIndex: '01',
    },
    services: {
      eyebrow: 'НАСТРОЙКА',
      title: 'Сервисы и исключения',
      subtitle: 'Что проверять при подборе и для каких сайтов обход не нужен',
      markIndex: '02',
    },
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
    notChecked: 'Не проверяется',
  },

  restart: {
    message: 'Настройки изменены. Перезапустить подбор, чтобы они применились?',
    action: 'Перезапустить подбор',
    pending: 'Перезапуск…',
    later: 'Позже',
  },

  services: {
    loading: 'Загружаем настройки…',
    retry: 'Повторить',
    noneEnabled: 'Не выбран ни один сервис для проверки. Включите хотя бы один, иначе подбор стратегии не запустится.',
    eyebrow: 'СЕРВИСЫ',
    title: 'Сервисы',
    hint: 'Домены сервисов всегда получают обход. Выключенный сервис не проверяется при подборе, но его домены всё равно обходятся: чтобы убрать обход домена, добавьте его в исключения.',
    listLabel: 'Список сервисов',
    builtinBadge: 'Встроенный',
    switchLabel: 'Проверять при подборе',
    switchAria: (name: string) => `Проверять при подборе: ${name}`,
    domainsLabel: (name: string) => `Домены сервиса ${name}`,
    moreDomains: (count: number) => `+${count}`,
    moreDomainsAria: (count: number, rest: string) => `и ещё ${count}: ${rest}`,
    probeUrl: 'Адрес проверки',
    add: 'Добавить сервис',
    edit: 'Изменить',
    editAria: (name: string) => `Изменить сервис ${name}`,
    remove: 'Удалить',
    removeAria: (name: string) => `Удалить сервис ${name}`,
    limitReached: `Достигнут предел: ${MAX_CUSTOM_SERVICES} сервисов.`,
  },

  editor: {
    addTitle: 'Новый сервис',
    editTitle: (name: string) => `Изменение сервиса ${name}`,
    name: 'Название',
    namePlaceholder: 'Например, Steam',
    domains: 'Домены',
    domainsPlaceholder: 'steampowered.com\nsteamcommunity.com',
    domainsHint: 'По одному в строке или через запятую. Поддомены учитываются автоматически, маски не нужны.',
    domainsCount: (count: number) => `Распознано доменов: ${count}`,
    url: 'Адрес проверки (необязательно)',
    urlPlaceholder: 'https://store.steampowered.com/',
    urlHint: `Страница на одном из доменов сервиса, http или https. Без адреса проверяются первые ${MAX_PROBED_DOMAINS_PER_SERVICE} домена из списка.`,
    submitAdd: 'Добавить',
    submitSave: 'Сохранить',
    saving: 'Сохраняем…',
    cancel: 'Отмена',
    generalErrors: 'Не удалось сохранить сервис',
  },

  exclusions: {
    eyebrow: 'ИСКЛЮЧЕНИЯ',
    title: 'Исключения',
    hint: 'Домены, для которых обход не нужен: банки, Госуслуги и другие сайты, которые плохо работают с обходом. Поддомены учитываются автоматически, маски вроде *.example.com не нужны.',
    inputLabel: 'Домен',
    inputPlaceholder: 'sberbank.ru',
    inputHint: 'Можно вставить несколько доменов через пробел или запятую.',
    add: 'Добавить',
    listLabel: 'Список исключений',
    remove: (domain: string) => `Убрать исключение ${domain}`,
    empty:
      'Исключений пока нет. Добавьте домен банка или госсервиса, и он всегда будет открываться напрямую, без обхода.',
    emptyInput: 'Укажите домен.',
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
    settingsLoadFailed: 'Не удалось загрузить настройки.',
    settingsSaveFailed: 'Не удалось сохранить настройки.',
    restartFailed: 'Не удалось перезапустить подбор.',
  },
} as const;
