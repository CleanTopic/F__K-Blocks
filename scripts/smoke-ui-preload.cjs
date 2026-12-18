const { contextBridge } = require('electron');
let calls = 0;
contextBridge.exposeInMainWorld('zapret', { inspect: async () => ({ status: 'ready', installation: { root: 'test', luaFiles: ['test.lua'] }, checks: [{ id:'test', label:'Тестовый файл', status:'passed', message:`Проверка ${++calls}` }] }) });
