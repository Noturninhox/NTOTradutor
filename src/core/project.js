'use strict';
// Fluxo completo: detectar motor -> extrair textos -> traduzir (com memória/cache) -> aplicar nos arquivos.
const fs = require('./fsx');
const path = require('path');
const crypto = require('crypto');
const { GameContext } = require('./context');
const { PROVIDERS } = require('./translators');
const ph = require('./placeholders');

const ENGINES = [
  require('./engines/renpy'),
  require('./engines/rpgmv'),
  require('./engines/rpgace'),
  require('./engines/unity'),
  require('./engines/unreal'),
  require('./engines/gamemaker'),
  require('./engines/tyrano'),
  require('./engines/persona'),
  require('./engines/yakuza'),
  require('./engines/falcom'),
  require('./engines/nier'),
  require('./engines/generic'),
];
const engineById = (id) => ENGINES.find(e => e.id === id);

function resolveGameDir(p) {
  let dir = path.resolve(p);
  if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir);
  return dir;
}

function gameName(dir) {
  const exe = fs.readdirSync(dir).find(f => /\.exe$/i.test(f) && !/^(unins|UnityCrashHandler|crashpad|notification_helper|vc_redist|dxsetup|UE4PrereqSetup)/i.test(f));
  return exe ? exe.replace(/\.exe$/i, '').replace(/[-_]+/g, ' ') : path.basename(dir);
}

function excludesFor(detected) {
  return detected.flatMap(d => engineById(d.id).owns || []);
}

function detect(gamePath) {
  const dir = resolveGameDir(gamePath);
  if (!fs.existsSync(dir)) throw new Error('Pasta não encontrada: ' + dir);
  const ctx = new GameContext(dir);
  const found = [];
  for (const e of ENGINES) {
    if (e.id === 'generic') continue;
    try { const r = e.detect(ctx); if (r) found.push({ id: e.id, name: r.label || e.name, mode: e.mode, ...r }); } catch { /* ignora */ }
  }
  try {
    const g = engineById('generic').detect(ctx, { exclude: excludesFor(found) });
    if (g) found.push({ id: 'generic', name: g.label, mode: 'files', ...g });
  } catch { /* ignora */ }
  found.sort((a, b) => b.score - a.score);
  return { dir, name: gameName(dir), engines: found, hasBackup: ctx.hasBackup() };
}

// ---------- memória de tradução ----------
class Memory {
  constructor(dataDir, gameDir) {
    const id = crypto.createHash('sha1').update(gameDir.toLowerCase()).digest('hex').slice(0, 16);
    this.file = path.join(dataDir, 'projetos', `${id}.json`);
    this.data = { gameDir, langs: {} };
    try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* novo */ }
    this.dirty = 0;
  }
  table(lang) { return (this.data.langs[lang] = this.data.langs[lang] || {}); }
  get(lang, key) { return this.table(lang)[key]; }
  set(lang, key, v) { this.table(lang)[key] = v; this.dirty++; if (this.dirty >= 50) this.save(); }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
    this.dirty = 0;
  }
}

class Project {
  constructor({ gamePath, dataDir, toolsDir }) {
    this.dir = resolveGameDir(gamePath);
    this.ctx = new GameContext(this.dir);
    this.dataDir = dataDir;
    this.toolsDir = toolsDir;
    this.memory = new Memory(dataDir, this.dir);
    this.extracted = new Map(); // engineId -> resultado
  }

  async extract(engineIds, opts = {}, log = () => {}) {
    const det = detect(this.dir);
    const exclude = excludesFor(det.engines.filter(d => engineIds.includes(d.id) && d.id !== 'generic'));
    const result = [];
    for (const id of engineIds) {
      const e = engineById(id);
      log(`Lendo textos (${e.name})...`);
      const r = await e.extract(this.ctx, { ...opts, exclude });
      r.engine = id;
      r.units.forEach(u => { if (u.selected === undefined) u.selected = true; u.engine = id; });
      this.extracted.set(id, r);
      result.push(r);
    }
    return result;
  }

  // Lista de unidades pendentes (selecionadas, com texto traduzível e sem tradução na memória)
  pending(target) {
    const seen = new Set();
    const list = [];
    for (const r of this.extracted.values()) {
      for (const u of r.units) {
        if (!u.selected || seen.has(u.key)) continue;
        seen.add(u.key);
        if (!ph.hasTranslatableText(u.text, u.kind)) continue;
        if (this.memory.get(target, u.key) === undefined) list.push(u);
      }
    }
    return list;
  }

  stats(target) {
    let total = 0, done = 0;
    const seen = new Set();
    for (const r of this.extracted.values()) for (const u of r.units) {
      if (!u.selected || seen.has(u.key) || !ph.hasTranslatableText(u.text, u.kind)) continue;
      seen.add(u.key); total++;
      if (this.memory.get(target, u.key) !== undefined) done++;
    }
    return { total, done };
  }

  async translate(settings, onProgress = () => {}, signal) {
    const provider = PROVIDERS[settings.provider];
    if (!provider) throw new Error('Serviço de tradução desconhecido.');
    const target = settings.target;
    const from = settings.source || 'auto';
    const todo = this.pending(target);
    const st = this.stats(target);
    let done = st.done;
    onProgress({ done, total: st.total });
    // monta lotes
    const batches = [];
    let cur = [], chars = 0;
    for (const u of todo) {
      const p = ph.protect(u.text, u.kind);
      const len = p.text.length;
      if (cur.length && (cur.length >= provider.batchSize || chars + len > provider.batchChars)) { batches.push(cur); cur = []; chars = 0; }
      cur.push({ u, p }); chars += len;
    }
    if (cur.length) batches.push(cur);
    const opts = { apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl, gameName: settings.gameName, signal };
    let idx = 0;
    let firstError = null;
    const worker = async () => {
      while (idx < batches.length && !firstError) {
        if (signal && signal.aborted) return;
        const b = batches[idx++];
        try {
          const out = await provider.translateBatch(b.map(x => x.p.text), from, target, opts);
          b.forEach((x, i) => {
            let t = ph.restore(String(out[i] ?? '').trim(), x.p.codes);
            // preserva espaços nas pontas do original
            const lead = /^\s*/.exec(x.u.text)[0], trail = /\s*$/.exec(x.u.text)[0];
            t = lead + t + trail;
            this.memory.set(target, x.u.key, t);
          });
          done += b.length;
          onProgress({ done, total: st.total, sample: { from: b[0].u.text, to: this.memory.get(target, b[0].u.key) } });
        } catch (e) {
          if (signal && signal.aborted) return;
          firstError = e;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.max(1, provider.concurrency) }, worker));
    } finally { this.memory.save(); }
    if (firstError) throw firstError;
    if (signal && signal.aborted) throw new Error('cancelado');
    return this.stats(target);
  }

  setTranslation(target, key, value) {
    if (value === null || value === '') delete this.memory.table(target)[key];
    else this.memory.set(target, key, value);
    this.memory.save();
  }

  lookupFor(engineId, target) {
    const r = this.extracted.get(engineId);
    const allowed = new Set(r ? r.units.filter(u => u.selected).map(u => u.key) : []);
    return (key) => (allowed.has(key) ? this.memory.get(target, key) : undefined);
  }

  async apply(engineIds, settings, log = () => {}) {
    const results = [];
    for (const id of engineIds) {
      const e = engineById(id);
      log(`Gravando tradução (${e.name})...`);
      const r = this.extracted.get(id);
      const genericFiles = id === 'generic' && r ? [...new Set(r.units.filter(u => u.selected).map(u => u.file))] : undefined;
      const det = detect(this.dir);
      const exclude = excludesFor(det.engines.filter(d => engineIds.includes(d.id) && d.id !== 'generic'));
      const res = await e.apply(this.ctx, this.lookupFor(id, settings.target), {
        ...settings, toolsDir: this.toolsDir, extracted: id === 'renpy' ? r : undefined, genericFiles, exclude,
      });
      results.push({ engine: id, ...res });
    }
    return results;
  }

  restore() { return this.ctx.restore(); }
}

module.exports = { Project, detect, ENGINES, PROVIDERS };
