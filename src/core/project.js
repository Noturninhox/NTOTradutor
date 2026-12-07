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
  require('./engines/godot'),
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

// ---------- memória global (vale para todos os jogos) ----------
// Mesma frase no mesmo idioma = mesma tradução, sem gastar internet nem cota de novo.
class GlobalMemory {
  static open(dataDir, lang) {
    GlobalMemory.cache = GlobalMemory.cache || new Map();
    const key = path.join(dataDir, 'memoria_global', `${lang}.json`);
    if (!GlobalMemory.cache.has(key)) GlobalMemory.cache.set(key, new GlobalMemory(key));
    return GlobalMemory.cache.get(key);
  }
  constructor(file) {
    this.file = file;
    this.map = new Map();
    try { this.map = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch { /* novo */ }
    this.dirty = 0;
  }
  get(text) { return this.map.get(text); }
  set(text, t) { if (this.map.get(text) !== t) { this.map.set(text, t); if (++this.dirty >= 200) this.save(); } }
  save() {
    if (!this.dirty) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)));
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

  // Traduz tudo o que falta. Não para por limite de uso, cota ou queda de internet:
  // espera, troca de servidor (ou cai para o serviço grátis) e continua até terminar.
  // Só para se o usuário pausar.
  async translate(settings, onProgress = () => {}, signal) {
    let provider = PROVIDERS[settings.provider] || PROVIDERS.google;
    const target = settings.target;
    const from = settings.source || 'auto';
    const global = GlobalMemory.open(this.dataDir, target);
    const notes = [];
    // 1) o que já foi traduzido em outros jogos não precisa ir para a internet
    let reused = 0;
    for (const u of this.pending(target)) {
      const t = global.get(u.text);
      if (t !== undefined) { this.memory.set(target, u.key, t); reused++; }
    }
    if (reused) notes.push(`${reused.toLocaleString('pt-BR')} textos reaproveitados de traduções anteriores.`);
    const todo = this.pending(target);
    const st = this.stats(target);
    let done = st.done;
    onProgress({ done, total: st.total });
    // 2) lotes
    const makeBatches = (prov, list) => {
      const out = [];
      let cur = [], chars = 0;
      for (const x of list) {
        const len = x.p.text.length;
        if (cur.length && (cur.length >= prov.batchSize || chars + len > prov.batchChars)) { out.push(cur); cur = []; chars = 0; }
        cur.push(x); chars += len;
      }
      if (cur.length) out.push(cur);
      return out;
    };
    const items = todo.map(u => ({ u, p: ph.protect(u.text, u.kind) }));
    let queue = makeBatches(provider, items);
    const opts = () => ({ apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl, gameName: settings.gameName, signal });
    const save = (b, out) => {
      b.forEach((x, i) => {
        let t = ph.restore(String(out[i] ?? '').trim(), x.p.codes);
        const lead = /^\s*/.exec(x.u.text)[0], trail = /\s*$/.exec(x.u.text)[0];
        t = lead + t + trail;
        this.memory.set(target, x.u.key, t);
        global.set(x.u.text, t);
      });
      done += b.length;
      onProgress({ done, total: st.total, server: provider.chain ? provider.chain.status : null, sample: { from: b[0].u.text, to: this.memory.get(target, b[0].u.key) } });
    };
    const aborted = () => signal && signal.aborted;
    const pause = async (secs, message) => {
      for (let left = Math.ceil(secs); left > 0 && !aborted(); left--) {
        onProgress({ done, total: st.total, waiting: left, message });
        await new Promise(r => setTimeout(r, 1000));
      }
      if (!aborted()) onProgress({ done, total: st.total, message: 'Continuando…' });
    };
    let skipped = 0;
    let switched = false;
    const switchToFree = (why) => {
      if (switched || provider === PROVIDERS.google) return false;
      switched = true;
      notes.push(`${why} O restante foi traduzido pelo serviço grátis.`);
      provider = PROVIDERS.google;
      // refaz os lotes que faltam no tamanho do serviço grátis
      const rest = queue.flat();
      queue = makeBatches(provider, rest);
      return true;
    };
    let netWait = 5;
    const runBatch = async (b) => {
      for (let tries = 0; ; tries++) {
        if (aborted()) return;
        try {
          const out = await provider.translateBatch(b.map(x => x.p.text), from, target, opts());
          netWait = 5;
          save(b, out);
          return;
        } catch (e) {
          if (aborted()) return;
          if (e.code === 'QUOTA') {
            if (switchToFree('O serviço escolhido parou de responder.')) { queue.unshift(b); return; }
            await pause(300, 'A cota do serviço acabou. Tentando de novo em');
          } else if (e.code === 'LIMIT') {
            const secs = e.retryAfter || 30;
            await pause(secs, provider === PROVIDERS.google ? 'Os servidores grátis pediram uma pausa. A tradução continua sozinha em' : 'O serviço pediu uma pausa. Continuando em');
          } else if (e.code === 'NET' && provider.id === 'local' && tries >= 1) {
            if (switchToFree('A IA do seu PC não respondeu (o Ollama/LM Studio está aberto?).')) { queue.unshift(b); return; }
          } else if (e.code === 'NET') {
            await pause(e.retryAfter || netWait, 'Sem conexão com o serviço. Tentando de novo em');
            netWait = Math.min(netWait * 2, 60);
          } else if (/Use o endereço de uma IA/.test(e.message)) {
            if (switchToFree('O endereço da IA não é do seu PC.')) { queue.unshift(b); return; }
            throw e;
          } else if (b.length > 1) {
            // erro estranho num lote: traduz um por um para isolar o texto problemático
            for (const x of b) await runBatch([x]);
            return;
          } else if (tries >= 2) {
            skipped++; // um texto que o serviço recusa sempre: fica no original e a tradução segue
            return;
          }
        }
      }
    };
    const worker = async () => {
      while (queue.length && !aborted()) await runBatch(queue.shift());
    };
    try {
      await Promise.all(Array.from({ length: Math.max(1, provider.concurrency) }, worker));
      // se trocou de serviço no meio, ainda pode ter sobrado fila para os workers novos
      while (queue.length && !aborted()) await Promise.all(Array.from({ length: Math.max(1, provider.concurrency) }, worker));
    } finally { this.memory.save(); global.save(); }
    if (aborted()) throw new Error('cancelado');
    if (skipped) notes.push(`${skipped} texto(s) o serviço não conseguiu traduzir; eles ficaram no idioma original.`);
    return { ...this.stats(target), notes };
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
