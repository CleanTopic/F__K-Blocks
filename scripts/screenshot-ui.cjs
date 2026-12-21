// Renders the built renderer (out/renderer) with the mock API in scenario "demo" and saves PNG
// screenshots to docs/ui/screenshots/. Run after `npm run build`: `electron scripts/screenshot-ui.cjs`.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const renderer = path.join(__dirname, '../out/renderer/index.html');
const outDir = path.join(__dirname, '../docs/ui/screenshots');
const WIDTH = 1100;
const MIN_HEIGHT = 720;

// Helpers that run inside the page (same approach as scripts/smoke-ui.cjs).
const helpers = `(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const button = (label) => [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === label || b.getAttribute('aria-label') === label);
  const fill = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const input = (label) => {
    const l = [...document.querySelectorAll('label')].find((x) => x.innerText.trim().startsWith(label));
    return document.getElementById(l?.htmlFor);
  };
  window.shot = { sleep, button, fill, input };
})()`;

async function capture(win, name) {
  // Let entrance animations finish, then size the window to the whole page so nothing is cropped.
  await new Promise((resolve) => setTimeout(resolve, 900));
  win.setContentSize(WIDTH, MIN_HEIGHT);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const height = await win.webContents.executeJavaScript('document.documentElement.scrollHeight');
  win.setContentSize(WIDTH, Math.max(MIN_HEIGHT, height));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, `${name}.png`), image.toPNG());
  console.log(`saved ${name}.png (${WIDTH}x${Math.max(MIN_HEIGHT, height)})`);
}

const run = (win, code) =>
  win.webContents.executeJavaScript(`(async () => { const { sleep, button, fill, input } = window.shot; ${code} })()`);

app
  .whenReady()
  .then(async () => {
    fs.mkdirSync(outDir, { recursive: true });
    const win = new BrowserWindow({
      show: false,
      width: WIDTH,
      height: MIN_HEIGHT,
      useContentSize: true,
      webPreferences: { preload: path.join(__dirname, 'smoke-ui-preload.cjs'), contextIsolation: true, sandbox: true },
    });
    await win.loadFile(renderer, { query: { scenario: 'demo' } });
    await win.webContents.executeJavaScript(helpers);
    await run(win, `await sleep(400);`);
    await capture(win, 'status');

    await run(win, `button('Сервисы и исключения').click(); await sleep(300);`);
    await capture(win, 'services');

    // The form with validation errors: empty name, a bad domain and a bad URL.
    await run(
      win,
      `button('Добавить сервис').click(); await sleep(200);
       fill(input('Домены'), 'spotify.com, localhost');
       fill(input('Адрес проверки'), 'spotify.com/');
       button('Добавить').click(); await sleep(400);`,
    );
    await capture(win, 'services-edit');

    // The remaining screens: Settings, VPN (connected) and Sandbox.
    await run(win, `button('Настройки').click(); await sleep(300);`);
    await capture(win, 'settings');
    await run(
      win,
      `button('VPN').click(); await sleep(400);
       document.querySelector('[role=switch][aria-label="Включить экспериментальный режим VPN"]')?.click(); await sleep(400);
       button('Подключить')?.click(); await sleep(700);`,
    );
    await capture(win, 'vpn');
    await run(win, `button('sandbox').click(); await sleep(600);`);
    await capture(win, 'sandbox');

    // A saved change while protection is on offers a restart.
    await run(
      win,
      `button('Сервисы и исключения').click(); await sleep(300);
       button('Отмена')?.click(); await sleep(200);
       fill(input('Домен'), 'tinkoff.ru');
       button('Добавить').click(); await sleep(400);
       window.scrollTo(0, 0);`,
    );
    await capture(win, 'restart-banner');

    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
