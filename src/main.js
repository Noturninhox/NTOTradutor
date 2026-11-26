'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const { Project, detect, PROVIDERS } = require('./core/project');
const { LANGUAGES, SOURCE_LANGUAGES } = require('./core/languages');

const TOOLS = app.isPackaged ? path.join(process.resourcesPath, 'tools') : path.join(__dirname, '..', 'resources', 'tools');
const DATA = app.getPath('userData');
const CONFIG = path.join(DATA, 'config.json');

let win = null;
let project = null;
let abort = null;

// ---------- configurações (chaves de API ficam criptografadas pelo Windows quando possível) ----------
function loadConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    if (c.keys) {
      for (const [k, v] of Object.entries(c.keys)) {
        try { c.keys[k] = v.enc && safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(Buffer.from(v.enc, 'base64')) : (v.plain || ''); }
        catch { c.keys[k] = ''; }
      }
    }
    return c;
  } catch { return {}; }
}
function saveConfig(cfg) {
  const c = JSON.parse(JSON.stringify(cfg));
  if (c.keys) {
    for (const [k, v] of Object.entries(c.keys)) {
      c.keys[k] = safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(v || '').toString('base64') } : { plain: v || '' };
    }
  }
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(CONFIG, JSON.stringify(c, null, 2));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 940, minHeight: 640,
    backgroundColor: '#0d0b1a', title: 'NTO Tradutor', autoHideMenuBar: true,
    icon: path.join(__dirname, 'ui', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.NTO_SHOT) devScreenshot();
}

// Usado só nos testes automáticos: abre um jogo, executa passos e salva capturas de tela.
function devScreenshot() {
  const steps = JSON.parse(process.env.NTO_SHOT);
  win.webContents.once('did-finish-load', async () => {
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    for (const st of steps) {
      if (st.js) await win.webContents.executeJavaScript(st.js).catch(e => console.error(e));
      await wait(st.wait || 800);
      if (st.shot) fs.writeFileSync(st.shot, (await win.webContents.capturePage()).toPNG());
    }
    app.quit();
  });
}

const send = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const log = (msg) => send('log', msg);

function summary(results) {
  const units = results.flatMap(r => r.units);
  const groups = {};
  for (const u of units) {
    const g = `${u.engine}::${u.group || 'Textos'}`;
    groups[g] = groups[g] || { engine: u.engine, group: u.group || 'Textos', total: 0, selected: 0 };
    groups[g].total++; if (u.selected) groups[g].selected++;
  }
  return {
    total: units.length,
    selected: units.filter(u => u.selected).length,
    groups: Object.values(groups),
    warnings: results.flatMap(r => r.warnings || []),
    info: Object.fromEntries(results.map(r => [r.engine, r.info])),
    runtime: results.some(r => r.runtime),
  };
}

function allUnits() { return project ? [...project.extracted.values()].flatMap(r => r.units) : []; }

app.whenReady().then(() => {
  ipcMain.handle('init', () => ({
    languages: LANGUAGES, sourceLanguages: SOURCE_LANGUAGES,
    providers: Object.values(PROVIDERS).filter(p => !p.hidden).map(p => ({ id: p.id, name: p.name, needsKey: p.needsKey, defaultModel: p.defaultModel || '' })),
    config: loadConfig(), version: app.getVersion(),
  }));
  ipcMain.handle('save-config', (e, cfg) => { saveConfig(cfg); return true; });

  ipcMain.handle('pick-game', async (e, mode) => {
    const r = await dialog.showOpenDialog(win, mode === 'file'
      ? { title: 'Escolha o executável do jogo', properties: ['openFile'], filters: [{ name: 'Jogos', extensions: ['exe', 'x86_64', 'app', '*'] }] }
      : { title: 'Escolha a pasta do jogo', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('detect', (e, p) => {
    project = null;
    return detect(p);
  });

  ipcMain.handle('extract', async (e, { gamePath, engines, opts }) => {
    project = new Project({ gamePath, dataDir: DATA, toolsDir: TOOLS });
    const res = await project.extract(engines, opts || {}, log);
    return summary(res);
  });

  ipcMain.handle('stats', (e, target) => (project ? project.stats(target) : { total: 0, done: 0 }));

  ipcMain.handle('units', (e, { target, search, group, onlyMissing, page, pageSize }) => {
    let list = allUnits();
    const seen = new Set();
    list = list.filter(u => { if (seen.has(u.key)) return false; seen.add(u.key); return true; });
    if (group) list = list.filter(u => `${u.engine}::${u.group || 'Textos'}` === group);
    const tr = (u) => project.memory.get(target, u.key);
    if (search) {
      const s = search.toLowerCase();
      list = list.filter(u => u.text.toLowerCase().includes(s) || (tr(u) || '').toLowerCase().includes(s));
    }
    if (onlyMissing) list = list.filter(u => u.selected && tr(u) === undefined);
    const total = list.length;
    const ps = pageSize || 100;
    const items = list.slice(page * ps, page * ps + ps).map(u => ({ key: u.key, text: u.text, group: u.group, engine: u.engine, selected: u.selected, translation: tr(u) ?? '' }));
    return { total, items };
  });

  ipcMain.handle('set-selected', (e, { keys, group, selected }) => {
    const set = keys ? new Set(keys) : null;
    for (const u of allUnits()) {
      if ((set && set.has(u.key)) || (group && `${u.engine}::${u.group || 'Textos'}` === group)) u.selected = selected;
    }
    return summary([...project.extracted.values()]);
  });

  ipcMain.handle('set-translation', (e, { target, key, value }) => { project.setTranslation(target, key, value); return true; });

  ipcMain.handle('translate', async (e, settings) => {
    abort = new AbortController();
    const started = Date.now();
    let first = null;
    try {
      const st = await project.translate(settings, (p) => {
        if (first === null) first = p.done;
        const elapsed = (Date.now() - started) / 1000;
        const rate = (p.done - first) / Math.max(elapsed, 0.001);
        const eta = rate > 0 ? (p.total - p.done) / rate : null;
        send('progress', { ...p, eta });
      }, abort.signal);
      return { ok: true, ...st };
    } catch (err) {
      return { ok: false, error: err.message, cancelled: err.message === 'cancelado', ...project.stats(settings.target) };
    } finally { abort = null; }
  });
  ipcMain.handle('cancel', () => { if (abort) abort.abort(); return true; });

  ipcMain.handle('apply', async (e, { engines, settings }) => {
    try {
      const res = await project.apply(engines, settings, log);
      return { ok: true, results: res };
    } catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('restore', async (e, gamePath) => {
    try {
      const p = project && project.dir ? project : new Project({ gamePath, dataDir: DATA, toolsDir: TOOLS });
      return { ok: true, count: p.restore() };
    } catch (err) { return { ok: false, error: err.message }; }
  });

  ipcMain.handle('open-folder', (e, p) => shell.openPath(p));
  ipcMain.handle('open-url', (e, u) => { if (/^https:\/\//.test(u)) shell.openExternal(u); });

  createWindow();
});

app.on('window-all-closed', () => app.quit());
