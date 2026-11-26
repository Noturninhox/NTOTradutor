'use strict';
// RPG Maker XP / VX / VX Ace (Data/*.rxdata|rvdata|rvdata2, inclusive dentro de Game.rgssad/rgss2a/rgss3a)
const path = require('path');
const { load, dump, RString, RObject, RHash } = require('../formats/marshal');
const { readArchive } = require('../formats/rgss');
const { walk, makeCollector, makeApplier } = require('./rpgcommon');

const A = {
  isObj: (v) => v instanceof RObject || v instanceof RHash,
  keys: (o) => o instanceof RHash ? o.pairs.map((_, i) => String(i)) : [...o.ivars.keys()].map(k => k.replace(/^@/, '')),
  get: (o, k) => o instanceof RHash ? o.pairs[Number(k)][1] : o.ivars.get('@' + k),
  set: (o, k, v) => { if (o instanceof RHash) o.pairs[Number(k)][1] = v; else o.ivars.set('@' + k, v); },
  className: (o) => (o instanceof RObject ? o.cls : ''),
  isCmd: (v) => v instanceof RObject && v.cls === 'RPG::EventCommand',
  code: (c) => c.ivars.get('@code'),
  params: (c) => c.ivars.get('@parameters'),
  str: (v) => (v instanceof RString ? v.text : null),
  mkStr: (tpl, t) => new RString(Buffer.from(t, 'utf8'), tpl instanceof RString ? tpl.ivars : null),
  cloneCmd: (c, code, text) => {
    const o = new RObject('RPG::EventCommand');
    const tpl = c.ivars.get('@parameters')[0];
    for (const [k, v] of c.ivars) {
      if (k === '@parameters') o.ivars.set(k, [A.mkStr(tpl, text)]);
      else if (k === '@code') o.ivars.set(k, code);
      else o.ivars.set(k, v);
    }
    return o;
  },
};

const ARCHIVES = ['Game.rgss3a', 'Game.rgss2a', 'Game.rgssad'];
const EXT = /\.(rvdata2|rvdata|rxdata)$/i;

function archiveFile(ctx) { return ARCHIVES.find(a => ctx.exists(a)) || null; }

function detect(ctx) {
  const arc = archiveFile(ctx);
  const loose = ctx.list('Data', { recursive: false }).filter(f => EXT.test(f));
  if (!arc && !loose.length) return null;
  const ext = arc ? { 'Game.rgss3a': 'VX Ace', 'Game.rgss2a': 'VX', 'Game.rgssad': 'XP' }[arc]
    : /rvdata2$/i.test(loose[0]) ? 'VX Ace' : /rvdata$/i.test(loose[0]) ? 'VX' : 'XP';
  return { score: 100, label: `RPG Maker ${ext}`, details: arc ? `Arquivo criptografado ${arc}` : 'Dados soltos na pasta Data' };
}

// Devolve [{name, read}] dos arquivos de dados originais
function dataSources(ctx) {
  const arc = archiveFile(ctx);
  if (arc) {
    const a = readArchive(ctx.originalPath(arc));
    return { arc, archive: a, files: a.entries.filter(e => /^Data\//i.test(e.name) && EXT.test(e.name)) };
  }
  return { arc: null, files: ctx.list('Data', { recursive: false }).filter(f => EXT.test(f)).map(f => ({ name: `Data/${f}`, read: () => ctx.readFile(`Data/${f}`) })) };
}

const skip = (name) => /(Scripts|Animations|Tilesets|Areas)\./i.test(name);

async function extract(ctx) {
  const src = dataSources(ctx);
  const units = new Map();
  const warnings = [];
  for (const f of src.files) {
    if (skip(f.name)) continue;
    try { walk(load(f.read()), path.basename(f.name).replace(EXT, ''), A, makeCollector(units, f.name)); }
    catch (e) { warnings.push(`${f.name}: ${e.message}`); }
  }
  return { units: [...units.values()], info: { archive: src.arc }, warnings };
}

async function apply(ctx, lookup, opts = {}) {
  const src = dataSources(ctx);
  const stats = { n: 0 };
  const warnings = [];
  const out = new Map();
  for (const f of src.files) {
    if (skip(f.name)) continue;
    let data;
    try { data = load(f.read()); } catch (e) { warnings.push(`${f.name}: ${e.message}`); continue; }
    const before = stats.n;
    walk(data, path.basename(f.name).replace(EXT, ''), A, makeApplier(lookup, opts, stats));
    if (stats.n !== before) out.set(f.name, dump(data));
  }
  if (src.arc) {
    // O jogo passa a ler os arquivos soltos: extrai tudo do arquivo criptografado e tira ele do caminho.
    for (const e of src.archive.entries) {
      ctx.writeFile(e.name, out.get(e.name) || e.read());
    }
    ctx.removeFile(src.arc);
  } else {
    for (const [name, data] of out) ctx.writeFile(name, data);
  }
  return { translated: stats.n, warnings };
}

module.exports = { id: 'rpgace', name: 'RPG Maker XP/VX/VX Ace', mode: 'files', detect, extract, apply };
