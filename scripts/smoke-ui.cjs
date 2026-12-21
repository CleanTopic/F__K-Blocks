// UI smoke test: loads the built renderer (out/renderer) in a hidden Electron window with a
// mocked ZapretApi (scripts/smoke-ui-preload.cjs) and checks the main user flow.
// Run with `npm run smoke:ui` (builds first). Needs a display (macOS/Windows; xvfb on Linux).
const { app, BrowserWindow } = require('electron');
const path = require('path');

const renderer = path.join(__dirname, '../out/renderer/index.html');
const withMock = { preload: path.join(__dirname, 'smoke-ui-preload.cjs'), contextIsolation: true, sandbox: true };

async function openWindow(webPreferences, errors) {
  const win = new BrowserWindow({ show: false, width: 1100, height: 720, webPreferences });
  win.webContents.on('render-process-gone', (_e, details) => errors.push(`renderer gone: ${details.reason}`));
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') errors.push(event.message);
  });
  await win.loadFile(renderer);
  return win;
}

// Runs inside the page: clicks and waits are done there so the test reads like the user flow.
const flow = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (check) => { for (let i = 0; i < 50 && !check(); i++) await sleep(50); return !!check(); };
  const text = () => document.body.innerText;
  const power = () => document.querySelector('.power-button');
  const rows = () => [...document.querySelectorAll('.service-row')].map((row) => row.innerText.replace(/\\s+/g, ' ').trim());
  const svcRows = () => [...document.querySelectorAll('.svc-row')];
  const button = (label) => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === label || b.getAttribute('aria-label') === label);
  const banner = () => document.querySelector('.notice-restart');
  const updateBanner = () => document.querySelector('.notice-update');
  // React controlled inputs need the native setter plus an input event.
  const fill = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const field = (label) => [...document.querySelectorAll('label')].find((l) => l.innerText.trim().startsWith(label));
  const input = (label) => document.getElementById(field(label)?.htmlFor);
  const sw = (name) => document.querySelector('[role=switch][aria-label="Проверять при подборе: ' + name + '"]');
  const out = {};
  out.startupSplash = await waitFor(() => text().includes('Проверяем обновления') && document.querySelector('.workspace')?.hidden && !!document.querySelector('.window-controls'));
  out.startupFinished = await waitFor(() => !document.querySelector('.update-splash') && !document.querySelector('.workspace')?.hidden);

  // --- Update banner: a newer release is announced ---
  out.updateBanner = await waitFor(() => updateBanner()?.getAttribute('role') === 'status' && updateBanner().innerText.includes('Доступна версия 9.9.9'));
  out.updateNotes = !!updateBanner()?.querySelector('details pre')?.textContent.includes('Исправления');
  out.updateButtonsLabelled = !!button('Открыть страницу релиза версии 9.9.9') && !!button('Скрыть версию 9.9.9');
  button('Открыть страницу релиза версии 9.9.9').click();
  out.updateStillShown = !!updateBanner();

  out.initialOff = await waitFor(() => text().includes('Выключено'));
  out.powerLabelOn = power()?.getAttribute('aria-label') === 'Включить';
  out.servicesWaiting = rows().length === 2 && rows().every((row) => row.includes('Ожидает проверки'));

  power().click();
  out.testingShown = await waitFor(() => text().includes('Подбираем стратегию') && /1\\s+из\\s+2/.test(text()));
  out.progressbar = document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === '1';
  // The ready-made strategies fail: the automatic search shows its own phase and "variant N of M".
  out.generatingShown = await waitFor(() => text().includes('Автоподбор') && /вариант\\s+1\\s+из\\s+3/.test(text()) && /1\\s+из\\s+3/.test(text()));
  out.generatingCancellable = power()?.getAttribute('aria-label') === 'Остановить проверку';
  out.enabled = await waitFor(() => text().includes('Включено'));
  out.powerLabelOff = power()?.getAttribute('aria-label') === 'Выключить';
  out.servicesAvailable = rows().length === 2 && rows().every((row) => row.includes('Доступен'));
  out.detailsListed = document.querySelectorAll('.probe').length === 2;

  out.navStatusCurrent = document.querySelector('.nav-item[aria-current=page]')?.innerText.trim() === 'zapret';
  const [minimize, maximize, close] = document.querySelectorAll('.window-controls button');
  out.windowButtonsLabelled = [minimize, maximize, close].every((b) => b?.getAttribute('aria-label'));
  minimize.click(); maximize.click(); close.click();
  await waitFor(() => maximize.getAttribute('aria-label') === 'Восстановить окно');
  out.maximizeToggled = maximize.getAttribute('aria-label') === 'Восстановить окно';

  // --- Services and exclusions (protection is on, so saving offers a restart) ---
  button('Сервисы и исключения').click();
  out.servicesScreen = await waitFor(() => document.querySelector('h1')?.innerText === 'Сервисы и исключения');
  out.navServicesCurrent = document.querySelector('.nav-item[aria-current=page]')?.innerText.trim() === 'Сервисы и исключения';
  out.titleBarSection = document.querySelector('.brand')?.innerText.includes('F__K');
  out.documentTitle = document.title === 'F__K Blocks · Сервисы и исключения';
  out.builtinRows = svcRows().length === 2 && svcRows()[0].innerText.includes('Discord') && svcRows()[1].innerText.includes('YouTube');
  out.builtinNotRemovable = svcRows().every((row) => !row.querySelector('button[aria-label^="Удалить"]') && !row.querySelector('button[aria-label^="Изменить"]'));
  out.builtinSwitchesOn = sw('Discord')?.getAttribute('aria-checked') === 'true' && sw('YouTube')?.getAttribute('aria-checked') === 'true';
  out.exclusionsEmpty = text().includes('Исключений пока нет');
  out.noBannerYet = !banner();
  out.updateBannerOnServices = !!updateBanner();

  // Validation: an empty name and a bad URL are reported next to the fields, focus goes to the first one.
  button('Добавить сервис').click();
  out.formOpened = await waitFor(() => !!field('Название'));
  fill(input('Домены'), 'steampowered.com, steamcommunity.com');
  fill(input('Адрес проверки'), 'ftp://steampowered.com');
  button('Добавить').click();
  out.nameError = await waitFor(() => document.querySelector('[role=alert]')?.innerText.includes('Укажите название сервиса.'));
  out.nameInvalid = input('Название')?.getAttribute('aria-invalid') === 'true';
  out.nameDescribed = !!document.getElementById(input('Название')?.getAttribute('aria-describedby') ?? '')?.innerText.includes('Укажите название');
  out.urlInvalid = input('Адрес проверки')?.getAttribute('aria-invalid') === 'true';
  out.focusOnFirstError = document.activeElement === input('Название');
  out.noBannerAfterError = !banner();

  fill(input('Название'), 'Steam');
  fill(input('Адрес проверки'), 'https://store.steampowered.com/');
  button('Добавить').click();
  out.customAdded = await waitFor(() => svcRows().length === 3 && svcRows()[2].innerText.includes('Steam'));
  out.customDomains = svcRows()[2]?.innerText.includes('steamcommunity.com');
  out.customUrl = svcRows()[2]?.innerText.includes('https://store.steampowered.com/');
  out.customActionsLabelled = !!button('Изменить сервис Steam') && !!button('Удалить сервис Steam');
  out.restartBanner = await waitFor(() => banner()?.getAttribute('role') === 'status' && banner().innerText.includes('Новые настройки применятся'));

  // Exclusions: several domains at once; subdomain handling is done by the main process.
  fill(input('Домен'), 'GosUslugi.ru, sberbank.ru');
  button('Добавить').click();
  out.exclusionsAdded = await waitFor(() => document.querySelectorAll('.chips-removable .chip').length === 2);
  out.exclusionRemovable = !!button('Убрать исключение sberbank.ru');

  // Switches: YouTube off, then the warning when nothing is left to check.
  sw('YouTube').click();
  out.youtubeOff = await waitFor(() => sw('YouTube')?.getAttribute('aria-checked') === 'false');
  sw('Discord').click();
  sw('Steam').click();
  out.noneEnabledWarning = await waitFor(() => text().includes('Все сервисы выключены'));
  sw('Steam').click();
  out.warningGone = await waitFor(() => !text().includes('Все сервисы выключены'));

  // Restart offered by the banner.
  button('Перезапустить подбор').click();
  out.restartRequested = await waitFor(() => !banner());

  // Editing and removing a custom service.
  button('Изменить сервис Steam').click();
  out.editOpened = await waitFor(() => input('Название')?.value === 'Steam');
  button('Отмена').click();
  out.editClosed = await waitFor(() => !field('Название') && document.activeElement === button('Изменить сервис Steam'));
  button('Удалить сервис Steam').click();
  out.customRemoved = await waitFor(() => svcRows().length === 2);
  out.bannerAgain = await waitFor(() => !!banner());
  button('Позже').click();
  out.bannerDismissed = await waitFor(() => !banner());

  // --- Updates: switch, manual check, hiding the announced version ---
  out.updatesMoved = !document.getElementById('updates-title');
  button('Настройки').click();
  out.settingsScreen = await waitFor(() => document.title === 'F__K Blocks · Настройки' && !!document.getElementById('updates-title'));
  const updatesSwitch = () => document.querySelector('[role=switch][aria-label="Проверять обновления автоматически"]');
  out.updatesSwitchOn = updatesSwitch()?.getAttribute('aria-checked') === 'true';
  updatesSwitch().click();
  out.updatesSwitchOff = await waitFor(() => updatesSwitch()?.getAttribute('aria-checked') === 'false');
  updatesSwitch().click();
  out.updatesSwitchOnAgain = await waitFor(() => updatesSwitch()?.getAttribute('aria-checked') === 'true');
  const gitLogin = () => button('Вход через Git Credential Manager');
  out.loginOptIn = gitLogin()?.getAttribute('aria-checked') === 'false';
  gitLogin().click();
  out.loginEnabled = await waitFor(() => gitLogin()?.getAttribute('aria-checked') === 'true');
  out.noRestartForUpdateSwitch = !banner();
  button('Проверить сейчас').click();
  out.checkFound = await waitFor(() => text().includes('Найдена версия 9.9.9'));
  button('Обновить и перезапустить').click();
  out.installSplash = await waitFor(() => text().includes('Устанавливаем обновление') && document.querySelector('.workspace')?.hidden);
  out.installFallback = await waitFor(() => text().includes('Не удалось установить обновление') && !!button('Открыть страницу релиза версии 9.9.9'));
  button('Скрыть версию 9.9.9').click();
  out.updateHidden = await waitFor(() => !updateBanner());
  button('Проверить сейчас').click();
  out.checkLatest = await waitFor(() => text().includes('Установлена последняя версия.'));

  // --- Found strategy: details of the automatic search result, then the reset button ---
  out.generatedSection = text().includes('Найденная стратегия') && text().includes('multisplit, позиция midsld') && text().includes('v1.0.4');
  out.generatedArgs = text().includes('--lua-desync=multisplit:pos=midsld');
  const searchSwitch = document.querySelector('[role=switch][aria-label="Полный перебор вариантов при автоподборе"]');
  out.autoSearchSwitchOff = searchSwitch?.getAttribute('aria-checked') === 'false';
  button('Сбросить найденную стратегию multisplit, позиция midsld').click();
  out.generatedReset = await waitFor(() => text().includes('Автоподбор не понадобился') && !button('Сбросить'));
  out.noRestartForReset = !banner();

  // Back to the status screen: the disabled services are shown as not checked.
  button('zapret').click();
  out.statusScreen = await waitFor(() => document.querySelector('h1')?.innerText === 'zapret' && !!power());
  out.protectionKept = await waitFor(() => text().includes('Включено'));
  out.disabledRows = rows().length === 2 && rows().every((row) => row.includes('Не проверяется'));
  out.windowTitleBack = document.title === 'F__K Blocks · zapret';

  power().click();
  out.turnedOff = await waitFor(() => text().includes('Выключено'));
  // --- Experimental VPN screen: off by default; profiles and per-program lists; connect and disconnect ---
  button('VPN').click();
  out.vpnScreen = await waitFor(() => document.querySelector('h1')?.innerText === 'VPN' && text().includes('Экспериментальный режим'));
  out.vpnTitle = document.title === 'F__K Blocks · VPN';
  out.vpnOffByDefault = document.querySelector('[role=switch][aria-label="Включить экспериментальный режим VPN"]')?.getAttribute('aria-checked') === 'false';
  out.vpnConnectBlocked = button('Подключить')?.disabled === true;
  document.querySelector('[role=switch][aria-label="Включить экспериментальный режим VPN"]').click();
  out.vpnExperimentalOn = await waitFor(() => document.querySelector('[role=switch][aria-label="Включить экспериментальный режим VPN"]')?.getAttribute('aria-checked') === 'true');
  out.vpnNeedsProfile = text().includes('Сначала добавьте профиль.');
  fill(document.getElementById('vpn-import-text'), 'hello world');
  button('Импортировать').click();
  out.vpnBadImport = await waitFor(() => !!document.querySelector('.form-errors[role=alert]')?.innerText.includes('Не похоже'));
  fill(document.getElementById('vpn-import-text'), 'vless://3f1c2a7e-9b4d-4e6a-8c11-0a2b3c4d5e6f@vpn.example.com:443?security=tls');
  button('Импортировать').click();
  out.vpnProfileAdded = await waitFor(() => text().includes('Мой сервер') && text().includes('Reality · xtls-rprx-vision'));
  out.vpnSecretCleared = document.getElementById('vpn-import-text').value === '';
  out.vpnSelected = await waitFor(() => !!button('Выбрать профиль Мой сервер')?.disabled);
  button('Открыть Cisco').click();
  await sleep(0);
  await waitFor(()=>!button('Открыть Cisco').disabled);
  fill(document.querySelector('[aria-label="Сервер Cisco"]'), 'vpn.example.org');
  await waitFor(()=>!button('Подключить Cisco').disabled);
  button('Подключить Cisco').click();
  out.ciscoPolled = await waitFor(()=>!!button('Отключить Cisco') && text().includes('10.90.0.2'));
  out.ciscoModes=text().includes('IPv4 — через VPN только сети')&&text().includes('IPv6 — трафик заблокирован');
  button('Отключить Cisco').click();
  out.ciscoDisconnected = await waitFor(()=>!!button('Подключить Cisco'));
  fill(document.getElementById('vpn-import-text'),'https://example.org/sub/mock');
  await waitFor(()=>!button('Импортировать').disabled);
  button('Импортировать').click();
  out.vpnMultiple = await waitFor(()=> text().includes('Добавлено профилей — 2. Пропущено — 1') && text().includes('🇩🇪 Berlin') && text().includes('NL Amsterdam'));
  out.vpnUrlCleared = document.getElementById('vpn-import-text').value==='' && !text().includes('sub/mock');
  fill(document.getElementById('vpn-profile-search'),'германия');
  out.vpnFilter = await waitFor(()=> !text().includes('NL Amsterdam') && text().includes('🇩🇪 Berlin'));
  fill(document.getElementById('vpn-profile-search'),'DE');
  out.vpnFilterCode = await waitFor(()=> !text().includes('NL Amsterdam') && text().includes('DE · Германия'));
  button('Выбрать профиль 🇩🇪 Berlin').click();
  out.vpnSwitch = await waitFor(()=>document.querySelector('.vpn-active')?.innerText.includes('🇩🇪 Berlin') && !button('Обновить подписку Europe').disabled);
  button('Обновить подписку Europe').click();
  out.vpnRefresh = await waitFor(()=>text().includes('Подписка обновлена.') && text().includes('NL Amsterdam'));
  button('sandbox').click();
  await waitFor(() => !!document.getElementById('sandbox-title'));
  out.sandboxList = await waitFor(()=>document.querySelectorAll('.installed-tile').length===80);
  document.getElementById('installed-grid').scrollIntoView();
  out.sandboxIcons = await waitFor(()=>!!document.querySelector('.installed-tile img'));
  button('Развернуть список').click();
  out.sandboxExpanded = await waitFor(()=>!!document.querySelector('.installed-grid.expanded'));
  fill(document.querySelector('.installed-search input[type=search]'),'Test79.exe');
  out.sandboxSearch = await waitFor(()=>document.querySelectorAll('.installed-tile').length===1 && text().includes('Demo 79'));
  fill(document.querySelector('.installed-search input[type=search]'),'');
  button('Свернуть список').click();
  const addButtons = () => [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === 'Добавить программу');
  addButtons()[0].click();
  out.vpnBypassAdded = await waitFor(() => text().includes('Game.exe') && text().includes('Games'));
  addButtons()[1].click();
  out.vpnBlockedAdded = await waitFor(() => text().includes('Tracker.exe'));
  out.vpnRemoveLabelled = !!button('Убрать программу Tracker.exe из списка');
  button('VPN').click();
  await waitFor(() => !!document.getElementById('vpn-status-title'));
  out.vpnConnectEnabled = button('Подключить')?.disabled === false;
  button('Подключить').click();
  out.vpnConnected = await waitFor(() => text().includes('VPN включён') && !!button('Отключить'));
  out.vpnLog = text().includes('Журнал движка');
  button('Отключить').click();
  out.vpnDisconnected = await waitFor(() => text().includes('VPN выключен') && !!button('Подключить'));

  // Routing mode: "only the selected programs", the kill switch (armed by default) and the blocked state.
  button('sandbox').click();
  await waitFor(() => !!document.getElementById('sandbox-title'));
  const killSwitchSwitch = () => document.querySelector('[role=switch][aria-label="Kill switch для выбранных программ"]');
  out.vpnModeAllDefault = button('Весь трафик')?.getAttribute('aria-pressed') === 'true' && killSwitchSwitch()?.disabled === true && text().includes('Мимо VPN');
  button('Только выбранные программы').click();
  out.vpnModeSelected = await waitFor(() => button('Только выбранные программы')?.getAttribute('aria-pressed') === 'true' && text().includes('Маршруты приложений'));
  out.vpnBypassHidden = !text().includes('Мимо VPN');
  out.vpnKillSwitchDefaultOn = killSwitchSwitch()?.getAttribute('aria-checked') === 'true';
  button('Добавить .exe сразу в VLESS').click();
  out.vpnSelectedAdded = await waitFor(() => text().includes('Chat.exe'));
  button('Подключить VPN').click();
  out.vpnKillSwitchActive = await waitFor(() => text().includes('Kill switch включён: выбранные программы не выйдут'));
  const tile = name=>[...document.querySelectorAll('.installed-tile')].find(t=>t.innerText.includes(name));
  await waitFor(()=>!!tile('Demo 79') && !tile('Demo 79').disabled);
  const route = name => tile(name)?.querySelector('select');
  const assign = (name, value) => {
    const select = route(name);
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };
  assign('Chat.exe','');
  out.sandboxUnprotectWarning=await waitFor(()=>text().includes('последнее назначение VLESS'));
  button('Отменить изменения').click();
  out.sandboxCancelled=await waitFor(()=>route('Chat.exe')?.value==='vless' && !button('Сохранить маршруты'));
  assign('Demo 79','vless');
  assign('Demo 78','cisco');
  assign('Demo 77','zapret');
  assign('Demo 76','direct');
  out.sandboxPending=await waitFor(()=>document.querySelectorAll('.installed-tile[data-assigned=true]').length===5);
  button('Сохранить маршруты').click();
  out.sandboxApplied=await waitFor(()=>!button('Сохранить маршруты') && route('Demo 78')?.value==='cisco' && route('Demo 77')?.value==='zapret' && route('Demo 76')?.value==='direct');
  button('Показать TCP на плитках').click();
  out.tcpSample=await waitFor(()=>tile('Demo 78')?.innerText.includes('Ethernet 2 · 3 TCP'));
  fill(document.querySelector('[aria-label="Домен для проверки маршрута"]'),'example.org');
  await waitFor(()=>!button('Проверить сайт и IP').disabled);
  button('Проверить сайт и IP').click();
  out.routeResult=await waitFor(()=>text().includes('внешний IP 203.0.113.1')&&text().includes('example.org · 192.0.2.3 → Ethernet 2'));
  button('VPN').click();
  await waitFor(() => !!document.getElementById('vpn-status-title'));
  window.smokeProbe.vpnBlocked();
  out.vpnBlockedState = await waitFor(() => text().includes('Интернет для программ заблокирован') && !!button('Переподключить') && !!button('Очистить sandbox и снять блокировку'));
  button('Очистить sandbox и снять блокировку').click();
  out.vpnUnblocked = await waitFor(() => text().includes('VPN выключен') && !!button('Подключить'));
  button('sandbox').click();
  await waitFor(() => !!document.getElementById('sandbox-title'));
  killSwitchSwitch().click();
  out.vpnKillSwitchOff = await waitFor(() => killSwitchSwitch()?.getAttribute('aria-checked') === 'false');
  const isolation=()=>document.querySelector('[aria-label="Разрешать Cisco только выбранным программам"]');
  out.isolationNeedsCisco=isolation()?.disabled;
  await waitFor(()=>!button('Открыть Cisco').disabled);
  fill(document.querySelector('[aria-label="Сервер Cisco"]'),'vpn.example.org');
  await waitFor(()=>!button('Подключить Cisco').disabled);
  button('Подключить Cisco').click();
  await waitFor(()=>!isolation()?.disabled);
  isolation().click();
  out.isolationActive=await waitFor(()=>text().includes('Изоляция Cisco активна.'));
  isolation().click();
  out.isolationOff=await waitFor(()=>isolation()?.getAttribute('aria-checked')==='false');

  out.payloads = window.smokeProbe.payloads();
  out.calls = window.smokeProbe.calls();
  if (/Windows/i.test(navigator.userAgent)) {
    button('zapret').click();
    const picker = () => document.getElementById('zapret-apps-title');
    await waitFor(() => !!picker());
    picker().click();
    await waitFor(() => !!tile('Demo 0') && !tile('Demo 0').disabled);
    tile('Demo 0').click();
    await waitFor(() => !!button('Отменить изменения'));
    button('Отменить изменения').click();
    out.zapretDraftCancelled = await waitFor(() => tile('Demo 0')?.getAttribute('aria-pressed') === 'false');
    tile('Demo 0').click();
    await waitFor(() => !!button('Применить'));
    tile('Demo 1').click();
    await waitFor(() => document.querySelectorAll('.installed-tile[aria-pressed=true]').length === 2);
    button('Применить').click();
    out.zapretAppsSaved = await waitFor(() => picker().textContent.includes('выбрано 2'));
    button('Снять все отметки').click();
    await waitFor(() => !!button('Применить'));
    button('Применить').click();
    out.zapretServiceModeRestored = await waitFor(() => picker().textContent.includes('по сервисам'));
  }
  return out;
})()`;

app
  .whenReady()
  .then(async () => {
    const errors = [];
    const win = await openWindow(withMock, errors);
    const result = await win.webContents.executeJavaScript(flow);
    const title = win.getTitle();
    const update = 'updateSettings';
    const expectedCalls = [
      'getSettings',
      'getUpdateState',
      'openReleasePage',
      'setEnabled:true',
      'minimize',
      'toggleMaximize',
      'close',
      update, // invalid form (empty name, bad URL): rejected
      update, // Steam added
      update, // exclusions added
      update, // YouTube off
      update, // Discord off
      update, // Steam off
      update, // Steam on
      'restartSelection',
      update, // Steam removed
      update, // update check off
      update, // update check on
      update, // opt into GitHub credentials
      'checkForUpdates',
      'installUpdate',
      'dismissUpdate',
      'checkForUpdates',
      'resetGeneratedStrategy',
      'setEnabled:false',
      'vpn:getState',
      'vpn:setExperimental:true',
      'vpn:importProfile', // rejected
      'vpn:importProfile',
      'vpn:openCisco',
      'vpn:cisco:connect:vpn.example.org',
      'vpn:cisco:disconnect',
      'vpn:importProfile',
      'vpn:selectProfile',
      'vpn:refreshSubscription:de',
      'vpn:addApp:bypass',
      'vpn:addApp:blocked',
      'vpn:connect',
      'vpn:disconnect',
      'vpn:setRoutingMode:selected',
      'vpn:addApp:selected',
      'vpn:connect',
      'vpn:routes:vless,vless,cisco,zapret,direct',
      'getSettings',
      'vpn:disconnect', // "Очистить sandbox и снять блокировку"
      'vpn:setKillSwitch:false',
      'vpn:cisco:connect:vpn.example.org',
    ];
    const payloadsOk = (payloads) =>
      payloads.length === 11 &&
      payloads[10].useGitHubLogin === true &&
      payloads[0].services[0].name === '' &&
      payloads[0].services[0].domains.join() === 'steampowered.com,steamcommunity.com' &&
      payloads[1].services[0].name === 'Steam' &&
      payloads[2].exclusions.join() === 'GosUslugi.ru,sberbank.ru' &&
      payloads[3].builtin.youtube === false &&
      payloads[7].services.length === 0 &&
      payloads[7].exclusions.length === 2 &&
      payloads[0].checkUpdates === true &&
      payloads[8].checkUpdates === false &&
      payloads[9].checkUpdates === true;

    // Without the preload API the renderer must show an error instead of crashing.
    const bare = await openWindow({ contextIsolation: true, sandbox: true }, errors);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const unavailable = await bare.webContents.executeJavaScript(
      `document.body.innerText.includes('Служба приложения недоступна')`,
    );

    const checks = {
      title: title.includes('F__K Blocks'),
      ...Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'calls' && key !== 'payloads')),
      payloadsSent: payloadsOk(result.payloads),
      commandsIssued: JSON.stringify(result.calls) === JSON.stringify(expectedCalls),
      unavailableShown: unavailable,
      noConsoleErrors: errors.length === 0,
    };
    const failed = Object.entries(checks)
      .filter(([, ok]) => !ok)
      .map(([key]) => key);
    console.log(JSON.stringify({ checks, calls: result.calls, errors, failed }, null, 2));
    app.exit(failed.length ? 1 : 0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
