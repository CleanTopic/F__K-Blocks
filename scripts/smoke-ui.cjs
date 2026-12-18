const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
app.whenReady().then(async () => {
 let calls = 0;
 ipcMain.handle('zapret:inspect', async () => ({ status: 'ready', luaInitArgs: [], installation: { root: 'test', luaFiles: ['test.lua'] }, checks: [{ id:'test', label:'Тестовый файл', status:'passed', message:`Проверка ${++calls}` }] }));
 const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, '../out/preload/index.cjs'), contextIsolation: true, sandbox: true } });
 const errors = [];
 win.webContents.on('render-process-gone', (_e, details) => errors.push(`renderer gone: ${details.reason}`));
 win.webContents.on('console-message', (_event, level, message) => { if (level >= 2) errors.push(message); });
 await win.loadFile(path.join(__dirname, '../out/renderer/index.html'));
 await new Promise(resolve => setTimeout(resolve, 500));
 const initialCalls = calls;
 const result = await win.webContents.executeJavaScript(`(async () => { const text = document.body.innerText; const button = [...document.querySelectorAll('button')].find(x => x.textContent.includes('Проверить снова')); const initial = text.includes('Проверка 1'); button?.click(); await new Promise(r => setTimeout(r, 100)); return {title:document.title, brand:text.includes('F__K Blocks'), noChoice:!text.includes('Выбрать папку'), initial, repeated:document.body.innerText.includes('Проверка 2'), button:!!button}; })()`);
 console.log(JSON.stringify({result, initialCalls, finalCalls:calls, errors})); app.exit(Object.values(result).some(v => !v) || initialCalls !== 1 || calls !== 2 || errors.length ? 1 : 0);
}).catch(error => { console.error(error); app.exit(1); });
