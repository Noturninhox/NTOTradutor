'use strict';
// Unreal Engine 4/5: traduz os arquivos de localização (.locres) de dentro dos .pak
// e grava um pacote de patch (zzz_NTO_Traducao_P.pak) que o jogo carrega por cima.
const path = require('path');
const os = require('os');
const fs = require('../fsx');
const { PakFile, writePak } = require('../formats/pak');
const locres = require('../formats/locres');

const PATCH_NAME = 'zzz_NTO_Traducao_P.pak';

function pakDirs(ctx) {
  const all = ctx.list('', { recursive: true, filter: (f) => /\/Content\/Paks\/[^/]+\.pak$/i.test('/' + f) });
  return [...new Set(all.map(f => path.posix.dirname(f)))];
}

function detect(ctx) {
  const dirs = pakDirs(ctx);
  if (!dirs.length) {
    const loose = ctx.list('', { recursive: true, filter: f => /Localization\/.+\.locres$/i.test(f) });
    if (loose.length) return { score: 80, details: 'Arquivos .locres soltos', label: 'Unreal Engine' };
    return null;
  }
  const utoc = ctx.list(dirs[0], { recursive: false }).some(f => /\.utoc$/i.test(f));
  return { score: 100, label: utoc ? 'Unreal Engine 5 / IoStore' : 'Unreal Engine', details: `Pacotes em ${dirs[0]}` };
}

function openPaks(ctx, opts) {
  const res = [];
  const warnings = [];
  for (const d of pakDirs(ctx)) {
    for (const f of ctx.list(d, { recursive: false }).filter(x => /\.pak$/i.test(x) && !/^zzz_NTO_Traducao/i.test(x))) {
      const rel = `${d}/${f}`;
      try { res.push({ rel, pak: new PakFile(ctx.originalPath(rel), opts.aesKey) }); }
      catch (e) { warnings.push(`${rel}: ${e.message}`); }
    }
  }
  return { paks: res, warnings };
}

function cultureOf(p) { const m = /Localization\/[^/]+\/([^/]+)\/[^/]+\.locres$/i.exec(p); return m ? m[1] : null; }

function collectLocres(ctx, opts) {
  const { paks, warnings } = openPaks(ctx, opts);
  const found = []; // {source:'pak'|'loose', rel, name, culture, read}
  for (const { rel, pak } of paks) {
    for (const name of pak.list()) {
      if (/\.locres$/i.test(name) && /Localization\//i.test(name)) {
        found.push({ source: 'pak', pakRel: rel, pak, name, culture: cultureOf(name), read: () => pak.read(name) });
      }
    }
  }
  for (const f of ctx.list('', { recursive: true, filter: f => /Localization\/.+\.locres$/i.test(f) && !f.includes('/Paks/') })) {
    found.push({ source: 'loose', rel: f, name: f, culture: cultureOf(f), read: () => ctx.readFile(f) });
  }
  const cultures = {};
  for (const f of found) if (f.culture) cultures[f.culture] = (cultures[f.culture] || 0) + 1;
  let culture = opts.sourceCulture && cultures[opts.sourceCulture] ? opts.sourceCulture : null;
  if (!culture) culture = cultures.en ? 'en' : cultures['en-US'] ? 'en-US' : Object.keys(cultures).sort((a, b) => cultures[b] - cultures[a])[0];
  // se o mesmo arquivo existir em vários paks, o de patch (_P) / último vence
  const chosen = new Map();
  for (const f of found.filter(x => x.culture === culture)) chosen.set(f.name, f);
  return { files: [...chosen.values()], culture, cultures: Object.keys(cultures), paks, warnings };
}

async function extract(ctx, opts = {}) {
  const { files, culture, cultures, paks, warnings } = collectLocres(ctx, opts);
  const units = new Map();
  try {
    for (const f of files) {
      let data;
      try { data = locres.parse(f.read()); } catch (e) { warnings.push(`${f.name}: ${e.message}`); continue; }
      for (const s of data.strings) {
        if (!/\p{L}/u.test(s)) continue;
        if (!units.has(s)) units.set(s, { key: s, text: s, kind: 'generic', group: path.posix.basename(f.name, '.locres'), file: f.name });
      }
    }
  } finally { paks.forEach(p => p.pak.close()); }
  if (!files.length) warnings.push('Nenhum arquivo de localização (.locres) foi encontrado. Alguns jogos Unreal guardam o texto direto nos assets e não podem ser traduzidos por arquivo.');
  return { units: [...units.values()], info: { culture, cultures, files: files.length }, warnings };
}

async function apply(ctx, lookup, opts = {}) {
  const { files, paks, warnings } = collectLocres(ctx, opts);
  const byPak = new Map();
  let n = 0;
  try {
    for (const f of files) {
      let data;
      try { data = locres.parse(f.read()); } catch { continue; }
      let changed = false;
      data.strings = data.strings.map(s => { const t = lookup(s); if (t !== undefined && t !== s) { changed = true; n++; return t; } return s; });
      if (!changed) continue;
      const out = locres.serialize(data);
      if (f.source === 'loose') { ctx.writeFile(f.rel, out); continue; }
      const dir = path.posix.dirname(f.pakRel);
      const gk = `${dir}|${f.pak.mountPoint}|${f.pak.info.version}`;
      if (!byPak.has(gk)) byPak.set(gk, { dir, files: [], pak: f.pak });
      byPak.get(gk).files.push({ name: f.name, data: out });
    }
    let gi = 0;
    for (const g of byPak.values()) {
      const dir = g.dir;
      const pakName = gi++ === 0 ? PATCH_NAME : PATCH_NAME.replace('_P.pak', `_${gi}_P.pak`);
      const tmp = path.join(os.tmpdir(), `nto_${process.pid}_${Date.now()}.pak`);
      writePak(tmp, g.files, { version: g.pak.info.version, v8a: g.pak.info.v8a, mountPoint: g.pak.mountPoint });
      ctx.writeFile(`${dir}/${pakName}`, fs.readFileSync(tmp));
      fs.unlinkSync(tmp);
      const hasSig = ctx.list(dir, { recursive: false }).some(x => /\.sig$/i.test(x));
      if (hasSig) warnings.push('Este jogo usa assinatura de .pak (.sig). Se a tradução não aparecer, o jogo bloqueia pacotes não assinados.');
    }
  } finally { paks.forEach(p => p.pak.close()); }
  return { translated: n, warnings };
}

module.exports = { id: 'unreal', name: 'Unreal Engine', mode: 'files', detect, extract, apply };
