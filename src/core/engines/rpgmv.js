'use strict';
// RPG Maker MV / MZ (arquivos data/*.json)
const path = require('path');
const { walk, makeCollector, makeApplier } = require('./rpgcommon');

const A = {
  isObj: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
  keys: (o) => Object.keys(o),
  get: (o, k) => o[k],
  set: (o, k, v) => { o[k] = v; },
  className: () => '',
  isCmd: (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.code === 'number' && Array.isArray(v.parameters),
  code: (c) => c.code,
  params: (c) => c.parameters,
  str: (v) => (typeof v === 'string' ? v : null),
  mkStr: (tpl, t) => t,
  cloneCmd: (c, code, text) => ({ code, indent: c.indent, parameters: [text] }),
};

function dataDir(ctx) {
  for (const d of ['www/data', 'data', 'resources/app/www/data', 'resources/app/data']) {
    if (ctx.exists(`${d}/System.json`)) return d;
  }
  return null;
}

function detect(ctx) {
  const d = dataDir(ctx);
  if (!d) return null;
  const isMV = d.includes('www') || ctx.exists('www/js/rpg_core.js') || ctx.exists('js/rpg_core.js');
  return { score: 100, details: `dados em ${d}`, label: isMV ? 'RPG Maker MV' : 'RPG Maker MZ' };
}

function dataFiles(ctx, d) {
  return ctx.list(d, { recursive: false }).filter(f => /\.json$/i.test(f) && !/^(Animations|Tilesets)\.json$/i.test(f)).map(f => `${d}/${f}`);
}

async function extract(ctx) {
  const d = dataDir(ctx);
  const units = new Map();
  const warnings = [];
  for (const f of dataFiles(ctx, d)) {
    let data;
    try { data = JSON.parse(ctx.readFile(f).toString('utf8').replace(/^\uFEFF/, '')); } catch (e) { warnings.push(`${f}: ${e.message}`); continue; }
    walk(data, path.basename(f, '.json'), A, makeCollector(units, f));
  }
  return { units: [...units.values()], info: { dataDir: d }, warnings };
}

async function apply(ctx, lookup, opts = {}) {
  const d = dataDir(ctx);
  const stats = { n: 0 };
  for (const f of dataFiles(ctx, d)) {
    const raw = ctx.readFile(f).toString('utf8');
    let data;
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { continue; }
    const before = stats.n;
    walk(data, path.basename(f, '.json'), A, makeApplier(lookup, opts, stats));
    if (stats.n !== before) ctx.writeFile(f, Buffer.from(JSON.stringify(data), 'utf8'));
  }
  return { translated: stats.n, warnings: [] };
}

const owns = [/^(www\/|resources\/app\/(www\/)?)?data\/[^/]+\.json$/i];

module.exports = { owns, id: 'rpgmv', name: 'RPG Maker MV/MZ', mode: 'files', detect, extract, apply };
