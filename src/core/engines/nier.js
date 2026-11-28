'use strict';
// PlatinumGames / NieR:Automata: lê os pacotes de texto (DAT com .tmd e .smd) de dentro dos .cpk
// da pasta data e grava a versão traduzida como arquivo solto em data/ (o jogo carrega arquivos
// soltos por cima do .cpk). Os .cpk originais não são alterados.
const path = require('path');
const fs = require('../fsx');
const { CpkFile } = require('../formats/cpk');
const nr = require('../formats/nier');

const LANG_US = /_us\.(dat|dtt)$/i;
const TEXT_ENTRY = /\.(tmd|smd)$/i;

function cpks(ctx) {
  return ctx.list('', { recursive: true, filter: f => /(^|\/)data\/[^/]+\.cpk$/i.test(f) && !/NTO_Tradutor_Backup/i.test(f) });
}

function detect(ctx) {
  const root = ctx.list('', { recursive: false });
  const exe = root.find(f => /^NieRAutomata\.exe$/i.test(f));
  const list = cpks(ctx);
  if (!exe) {
    if (!list.length) return null;
    // sem o executável: confere se algum .cpk tem os pacotes de texto do NieR
    let found = false;
    for (const rel of list.slice(0, 20)) {
      try { const c = new CpkFile(ctx.originalPath(rel)); found = c.entries.some(e => LANG_US.test(e.path)); c.close(); } catch { /* ignora */ }
      if (found) break;
    }
    if (!found) return null;
  }
  return { score: exe ? 97 : 80, label: 'PlatinumGames / NieR:Automata', details: `${list.length} pacote(s) .cpk` };
}

// Lista os DATs de texto em inglês: [{rel (caminho solto em data/), read()}]
function textDats(ctx, warnings) {
  const found = new Map();
  for (const rel of cpks(ctx)) {
    let c;
    try { c = new CpkFile(ctx.originalPath(rel)); } catch (e) { warnings.push(`${rel}: ${e.message}`); continue; }
    try {
      for (const e of c.entries) {
        if (!LANG_US.test(e.path)) continue;
        const loose = path.posix.join(path.posix.dirname(rel), e.path);
        const data = c.read(e);
        found.set(loose, { rel: loose, data });
      }
    } finally { c.close(); }
  }
  // arquivos soltos originais (de outros mods ou versões) têm prioridade
  for (const rel of ctx.list('', { recursive: true, filter: f => /(^|\/)data\/.+_us\.(dat|dtt)$/i.test(f) && !/NTO_Tradutor_Backup/i.test(f) })) {
    if (!ctx.exists(rel)) continue;
    try { found.set(rel, { rel, data: ctx.readFile(rel) }); } catch { /* ignora */ }
  }
  return [...found.values()];
}

function processDat(buf, where, onText) {
  const dat = nr.parseDat(buf);
  const repl = new Map();
  for (const e of dat.entries) {
    if (!TEXT_ENTRY.test(e.name)) continue;
    const raw = nr.datRead(buf, e);
    const isTmd = /\.tmd$/i.test(e.name);
    let list;
    try { list = isTmd ? nr.parseTmd(raw) : nr.parseSmd(raw); } catch { continue; }
    let changed = false;
    for (const item of list) {
      const nt = onText({ text: item.text, where: `${where}/${e.name}`, id: item.id, smd: !isTmd });
      if (nt !== undefined && nt !== item.text) { item.text = nt; changed = true; }
    }
    if (changed) repl.set(e.index, isTmd ? nr.buildTmd(list) : nr.buildSmd(list));
  }
  return repl.size ? nr.datInject(buf, repl) : null;
}

// A fonte do jogo tem os acentos de francês/espanhol/italiano/alemão, mas não "ã"/"õ".
function fixChars(s) {
  return s.replace(/ã/g, 'a').replace(/õ/g, 'o').replace(/Ã/g, 'A').replace(/Õ/g, 'O')
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');
}

async function extract(ctx) {
  const warnings = [];
  const units = new Map();
  const dats = textDats(ctx, warnings);
  for (const d of dats) {
    try {
      processDat(d.data, d.rel, (u) => {
        if (!/\p{L}/u.test(u.text)) return undefined;
        if (!units.has(u.text)) units.set(u.text, { key: u.text, text: u.text, kind: 'generic', group: u.smd ? 'Legendas' : path.posix.basename(d.rel), file: u.where });
        return undefined;
      });
    } catch (e) { warnings.push(`${d.rel}: ${e.message}`); }
  }
  if (!dats.length) warnings.push('Nenhum pacote de texto em inglês (_us.dat) foi encontrado nos .cpk da pasta data.');
  return {
    units: [...units.values()],
    info: { dats: dats.length, note: 'Traduz interface (.tmd) e legendas (.smd). Jogue com o idioma inglês selecionado. Falas de missões em scripts (.bin) e textos .mcd ainda não são suportados.' },
    warnings,
  };
}

async function apply(ctx, lookup, opts = {}) {
  const warnings = [];
  let translated = 0, written = 0;
  for (const d of textDats(ctx, warnings)) {
    let nb;
    try {
      nb = processDat(d.data, d.rel, (u) => {
        const t = lookup(u.text);
        if (t === undefined || t === null || t === '') return undefined;
        translated++;
        let out = opts.keepAccents ? t : fixChars(t);
        if (u.smd && out.length >= nr.SMD_TEXT) out = out.slice(0, nr.SMD_TEXT - 1);
        return out;
      });
    } catch (e) { warnings.push(`${d.rel}: ${e.message}`); continue; }
    if (!nb) continue;
    // cria as pastas que não existiam (para a restauração apagar depois)
    const parts = path.posix.dirname(d.rel).split('/');
    for (let i = 1; i <= parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      if (!fs.existsSync(ctx.abs(dir))) { ctx.trackAddedDir(dir); fs.mkdirSync(ctx.abs(path.posix.dirname(d.rel)), { recursive: true }); break; }
    }
    ctx.writeFile(d.rel, nb);
    written++;
  }
  if (!written) warnings.push('Nada foi gravado: nenhuma tradução corresponde aos textos do jogo.');
  return { translated, warnings, files: written };
}

module.exports = {
  id: 'nier', name: 'PlatinumGames / NieR:Automata', mode: 'files',
  owns: [/(^|\/)data\/.+\.(cpk|dat|dtt)$/i],
  detect, extract, apply,
};
