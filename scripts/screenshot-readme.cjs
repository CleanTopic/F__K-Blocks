// Renders the four README pictures (.github/screenshots/*.png) from the built renderer (out/renderer)
// with the mock API in scenario "readme" (scripts/smoke-ui-preload.cjs). All data shown is made up.
// Run after `npm run build`: `electron scripts/screenshot-readme.cjs`.
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const renderer = path.join(__dirname, '../out/renderer/index.html');
const outDir = path.join(__dirname, '../.github/screenshots');
const WIDTH = 1040;
const OUT_WIDTH = 1650; // as the earlier pictures; the Retina capture is scaled down to it

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shots = [
  { name: 'zapret', height: 804, click: null },
  { name: 'vpn', height: 804, click: 'VPN' },
  { name: 'sandbox', height: 912, click: 'sandbox' },
  { name: 'settings', height: 912, click: 'Настройки' },
];

app
  .whenReady()
  .then(async () => {
    fs.mkdirSync(outDir, { recursive: true });
    const win = new BrowserWindow({
      show: false,
      width: WIDTH,
      height: 804,
      useContentSize: true,
      webPreferences: {
        preload: path.join(__dirname, 'smoke-ui-preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false, // a hidden window must still finish its transitions before the capture
      },
    });
    await win.loadFile(renderer, { query: { scenario: 'readme' } });
    await sleep(600);
    for (const { name, height, click } of shots) {
      win.setContentSize(WIDTH, height);
      if (click) {
        await win.webContents.executeJavaScript(
          `[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === ${JSON.stringify(click)}).click()`,
        );
      }
      await sleep(2500); // entrance animations and the program list
      const image = (await win.webContents.capturePage()).resize({ width: OUT_WIDTH, quality: 'best' });
      fs.writeFileSync(path.join(outDir, `${name}.png`), image.toPNG());
      console.log(`saved ${name}.png`, image.getSize());
    }
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
