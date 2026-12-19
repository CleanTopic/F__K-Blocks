/** All user-facing texts of the renderer (Russian). No i18n library: a plain module. */
import { MAX_CUSTOM_SERVICES, MAX_PROBED_DOMAINS_PER_SERVICE } from '../../shared/config';
import type { ZapretPhase } from '../../shared/contracts';

export const strings = {
  appName: 'F__K Blocks',
  documentTitle: (section: string) => `F__K Blocks · ${section}`,

  titleBar: {
    sections: { status: 'Состояние', services: 'Сервисы и исключения' },
    brandBold: 'Blocks',
    minimize: 'Свернуть',
    maximize: 'Развернуть',
    maximizeAria: 'Развернуть окно',
    restore: 'Восстановить',
    restoreAria: 'Восстановить окно',
    close: 'Закрыть',
  },

  sidebar: {
    navLabel: 'Разделы приложения',
    navStatus: 'Состояние',
    navServices: 'Сервисы и исключения',
  },

  /** Page titles (`<h1>`, visible to screen readers only: the sidebar already shows where the user is). */
  heading: {
    status: 'Состояние',
    services: 'Сервисы и исключения',
  },

  phase: {
    off: 'Выключено',
    checking: 'Подготовка',
    testing: 'Подбираем стратегию',
    generating: 'Автоподбор',
    on: 'Включено',
    stopping: 'Останавливаем',
    error: 'Не удалось включить',
  } satisfies Record<ZapretPhase, string>,

  mac: {
    webAvailable: 'Сайт отвечает',
    ariaLabel: 'Прокси для браузеров macOS',
    title: 'YouTube в браузерах',
    hint: 'Временное правило macOS только для YouTube. После нового подбора подключите браузеры заново.',
    needsCheck: 'Включите проверку YouTube в «Сервисах» и повторите подбор.',
    manualHint: 'Вручную для других клиентов —',
    connect: 'Подключить браузеры',
    disconnect: 'Отключить браузеры',
    connecting: 'Подключаем…',
    disconnecting: 'Отключаем…',
  },

  panel: {
    hintOff: 'Нажмите «Включить»: приложение переберёт стратегии и оставит ту, что открывает выбранные сервисы.',
    hintWaiting: 'Работа идёт, результата пока нет.',
    strategyLabel: 'Стратегия:',
  },

  progress: {
    caption: 'Проверка стратегий',
    autoCaption: 'Автоподбор: варианты',
    of: (current: number, total: number) => `${current}\u00a0из\u00a0${total}`,
  },

  power: {
    stopping: 'Остановка…',
    cancelCheck: 'Остановить проверку',
    turnOff: 'Выключить',
    turnOn: 'Включить',
    pending: 'Отправляем команду…',
  },

  results: {
    title: 'Доступность сервисов',
    waiting: 'Ожидает проверки',
    available: 'Доступен',
    hasErrors: 'Есть ошибки',
    notChecked: 'Не проверяется',
  },

  generated: {
    title: 'Найденная стратегия',
    hint: 'Если готовые стратегии не подошли, приложение само собирает варианты по алгоритму blockcheck2 из zapret2 и оставляет первый, который открывает выбранные сервисы. В следующий раз он проверяется сразу после последней рабочей стратегии.',
    none: 'Автоподбор не понадобился: пока что подошла одна из готовых стратегий.',
    nameLabel: 'Стратегия',
    foundLabel: 'Найдена',
    versionLabel: 'Версия zapret2',
    argsLabel: 'Параметры',
    httpArgsLabel: 'Параметры HTTP',
    quicArgsLabel: 'Параметры QUIC',
    fullLabel: 'Полный перебор',
    fullAria: 'Полный перебор вариантов при автоподборе',
    fullHint:
      'Выключено: быстрый подбор, около 45 самых результативных вариантов (3–5 минут). Включено: все варианты, до 25 минут. Действует при следующем автоподборе.',
    reset: 'Сбросить',
    resetAria: (name: string) => `Сбросить найденную стратегию ${name}`,
    resetting: 'Сбрасываем…',
    resetHint: 'После сброса подбор начнётся заново, если защита сейчас включена с этой стратегией.',
    failed: 'Не удалось сбросить стратегию. Попробуйте ещё раз.',
    date: (iso: string) =>
      new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }),
  },

  restart: {
    message: 'Новые настройки применятся после перезапуска подбора. Перезапустить сейчас?',
    action: 'Перезапустить подбор',
    pending: 'Перезапуск…',
    later: 'Позже',
  },

  update: {
    available: (version: string) => `Доступна версия ${version}`,
    open: 'Открыть страницу релиза',
    openAria: (version: string) => `Открыть страницу релиза версии ${version}`,
    hide: 'Скрыть',
    hideAria: (version: string) => `Скрыть версию ${version}`,
    notes: 'Что нового',
  },

  updates: {
    title: 'Обновления',
    hint: 'Приложение не обновляется само: оно только сообщает о новой версии и даёт ссылку на страницу релиза. Раз в сутки после запуска оно запрашивает у api.github.com последний релиз и ничего о вас не отправляет.',
    switchLabel: 'Проверять при запуске',
    switchAria: 'Проверять обновления при запуске',
    checkNow: 'Проверить сейчас',
    checking: 'Проверяем…',
    upToDate: 'Установлена последняя версия.',
    availableNow: (version: string) => `Найдена версия ${version}, ссылка выше.`,
    failed: 'Не удалось проверить обновления. Попробуйте позже.',
  },

  services: {
    loading: 'Загружаем настройки…',
    retry: 'Повторить',
    noneEnabled: 'Все сервисы выключены, подбирать стратегию не по чему. Включите хотя бы один.',
    title: 'Сервисы',
    hint: 'Домены сервисов всегда обходятся. Если выключить сервис, он не участвует в подборе, но его домены обход всё равно получают. Чтобы убрать обход, добавьте домен в исключения.',
    listLabel: 'Список сервисов',
    builtinMeta: 'встроенный',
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
    title: 'Исключения',
    hint: 'Сюда добавляют сайты, которым обход мешает: банки, Госуслуги. Они всегда открываются напрямую. Поддомены учитываются сами, маски вроде *.example.com не нужны.',
    inputLabel: 'Домен',
    inputPlaceholder: 'sberbank.ru',
    inputHint: 'Можно вставить несколько доменов через пробел или запятую.',
    add: 'Добавить',
    listLabel: 'Список исключений',
    remove: (domain: string) => `Убрать исключение ${domain}`,
    empty: 'Исключений пока нет. Добавьте домен банка или госсервиса, и он будет открываться без обхода.',
    emptyInput: 'Укажите домен.',
  },

  details: {
    summary: 'Подробнее о проверке',
    empty: 'Результатов пока нет.',
    success: 'Успешно',
    failureFallback: 'Ошибка',
    latency: (ms: number) => `${ms}\u00a0мс`,
    bundle: (ready: boolean) => `Файлы встроенного комплекта: ${ready ? 'проверены' : 'требуют внимания'}.`,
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
