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
  const out = {};

  out.initialOff = await waitFor(() => text().includes('Выключено'));
  out.powerLabelOn = power()?.getAttribute('aria-label') === 'Включить';
  out.servicesWaiting = rows().length === 2 && rows().every((row) => row.includes('Ожидает проверки'));

  power().click();
  out.testingShown = await waitFor(() => text().includes('Подбираем стратегию') && text().includes('1 / 2'));
  out.progressbar = document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow') === '1';
  out.enabled = await waitFor(() => text().includes('Включено'));
  out.powerLabelOff = power()?.getAttribute('aria-label') === 'Выключить';
  out.servicesAvailable = rows().length === 2 && rows().every((row) => row.includes('Доступен'));
  out.detailsListed = document.querySelectorAll('.probe').length === 2;

  const [minimize, maximize, close] = document.querySelectorAll('.window-controls button');
  out.windowButtonsLabelled = [minimize, maximize, close].every((b) => b?.getAttribute('aria-label'));
  minimize.click(); maximize.click(); close.click();
  await waitFor(() => maximize.getAttribute('aria-label') === 'Восстановить окно');
  out.maximizeToggled = maximize.getAttribute('aria-label') === 'Восстановить окно';

  power().click();
  out.turnedOff = await waitFor(() => text().includes('Выключено'));
  out.calls = window.smokeProbe.calls();
  return out;
})()`;

app
  .whenReady()
  .then(async () => {
    const errors = [];
    const win = await openWindow(withMock, errors);
    const result = await win.webContents.executeJavaScript(flow);
    const title = win.getTitle();
    const expectedCalls = ['setEnabled:true', 'minimize', 'toggleMaximize', 'close', 'setEnabled:false'];

    // Without the preload API the renderer must show an error instead of crashing.
    const bare = await openWindow({ contextIsolation: true, sandbox: true }, errors);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const unavailable = await bare.webContents.executeJavaScript(
      `document.body.innerText.includes('Служба приложения недоступна')`,
    );

    const checks = {
      title: title.includes('F__K Blocks'),
      ...Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'calls')),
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
