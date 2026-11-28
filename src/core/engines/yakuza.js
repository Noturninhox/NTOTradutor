'use strict';
// Ryu Ga Gotoku / Yakuza (0, Kiwami, Kiwami 2, 6, Judgment, Like a Dragon...).
// Traduz as tabelas ARMP (.bin) que ficam nos pacotes .par do banco de dados (db.par etc.)
// e em pastas soltas (data/db/...). Grava dentro do próprio .par: o arquivo novo vai para o fim
// e só o índice muda, então o backup guarda só o índice.
const path = require('path');
const fs = require('../fsx');
const yk = require('../formats/yakuza');
const { stripAccents } = require('../formats/atlus');

const KNOWN_EXE = /^(Yakuza\w*|LikeADragon\w*|Judgment|LostJudgment|Ishin\w*)\.exe$/i;
// pacotes onde costuma ficar texto (os de modelos/sons/texturas são ignorados)
const TEXT_PAR = /(^|\/)(db[^/]*|text[^/]*|talk[^/]*|msg[^/]*|story[^/]*|caption[^/]*|subtitle[^/]*|bootpar|puid[^/]*|cmn[^/]*)\.par$/i;
const IN_DB_DIR = /(^|\/)db(\.[^/]+)?\/.*\.par$/i;
const LOOSE_ARMP = /(^|\/)db(\.[^/]+)?\/.*\.bin$/i;
const MAX_ENTRY = 32 * 1024 * 1024;
const LANG_DIR = /(^|\/)(en|e|english)\//i;
const OTHER_LANG_DIR = /(^|\/)(ja|j|jp|zh|zhs|zht|ko|k|de|fr|it|es|pt|ru|c|t)\//i;

function parFiles(ctx) {
  return ctx.list('', {
    recursive: true,
    filter: f => /\.par$/i.test(f) && !/NTO_Tradutor_Backup/i.test(f) && (TEXT_PAR.test(f) || IN_DB_DIR.test(f)),
  });
}

function looseFiles(ctx) {
  return ctx.list('', { recursive: true, filter: f => LOOSE_ARMP.test(f) && !/NTO_Tradutor_Backup/i.test(f) });
}

function detect(ctx) {
  const root = ctx.list('', { recursive: false });
  const exe = root.find(f => KNOWN_EXE.test(f)) || (ctx.exists('media') ? ctx.list('media', { recursive: false }).find(f => KNOWN_EXE.test(f)) : null);
  const pars = parFiles(ctx);
  const anyPar = pars.length || ctx.list('', { recursive: true, filter: f => /\.par$/i.test(f) }).length;
  if (!exe && !pars.length) return null;
  if (!anyPar) return null;
  return {
    score: exe ? 96 : 70,
    label: exe ? `Ryu Ga Gotoku / Yakuza (${exe.replace(/\.exe$/i, '')})` : 'Ryu Ga Gotoku (.par)',
    details: `${pars.length} pacote(s) de texto`,
  };
}

// Só textos que parecem frase/rótulo (fora identificadores internos como "kiryu_01" ou "data/x.bin")
function looksLikeText(s) {
  if (!s || !/\p{L}/u.test(s)) return false;
  if (/^[\x21-\x7E]+$/.test(s)) {
    if (/[_/\\]|\.[a-z0-9]{2,4}$/i.test(s)) return false;
    if (/^[a-z0-9-]+$/.test(s)) return false; // tudo minúsculo e sem espaço = id
    if (/^[A-Z0-9_]+$/.test(s) && s.length > 3 && /\d/.test(s)) return false;
  }
  return true;
}

function openPar(ctx, rel) { return new yk.ParFile(ctx.abs(rel), { overlay: ctx.patchedRegions(rel) }); }

function pickEntries(par) {
  const bins = par.entries.filter(e => /\.bin$/i.test(e.path) && e.size <= MAX_ENTRY);
  const hasEn = bins.some(e => LANG_DIR.test(e.path));
  return hasEn ? bins.filter(e => !OTHER_LANG_DIR.test(e.path)) : bins;
}

function walk(ctx, onText, onPar, onLoose, warnings) {
  const pars = parFiles(ctx);
  const open = [];
  let tables = 0;
  for (const rel of pars) {
    let par;
    try { par = openPar(ctx, rel); } catch (e) { warnings.push(`${rel}: ${e.message}`); continue; }
    open.push(par);
    for (const e of pickEntries(par)) {
      let head;
      try { head = par.head(e, 8); } catch { continue; }
      const tag = head.toString('latin1', 0, 4);
      if (tag !== 'armp' && tag !== 'SLLZ') continue;
      let buf;
      try { buf = par.read(e); } catch (err) { warnings.push(`${rel}/${e.path}: ${err.message}`); continue; }
      if (!yk.isArmp(buf)) continue;
      tables++;
      try {
        const nb = processArmp(buf, `${path.basename(rel)}/${e.path}`, onText);
        if (nb && onPar) onPar(rel, par, e, nb);
      } catch (err) { warnings.push(`${rel}/${e.path}: ${err.message}`); }
    }
  }
  for (const rel of looseFiles(ctx)) {
    let buf;
    try { buf = ctx.readFile(rel); } catch { continue; }
    if (yk.isSllz(buf)) { try { buf = yk.sllzDecompress(buf); } catch { continue; } }
    if (!yk.isArmp(buf)) continue;
    tables++;
    try {
      const nb = processArmp(buf, rel, onText);
      if (nb && onLoose) onLoose(rel, nb);
    } catch (err) { warnings.push(`${rel}: ${err.message}`); }
  }
  if (!onPar) open.forEach(p => p.close());
  return { pars, tables, open: onPar ? open : [] };
}

function processArmp(buf, where, onText) {
  return yk.armpReplace(buf, (text) => onText({ text, where }));
}

async function extract(ctx) {
  const warnings = [];
  const units = new Map();
  const { pars, tables } = walk(ctx, (u) => {
    const t = u.text.replace(/\r\n/g, '\n');
    if (!looksLikeText(t)) return undefined;
    if (!units.has(u.text)) units.set(u.text, { key: u.text, text: u.text, kind: 'generic', group: path.posix.basename(u.where, '.bin'), file: u.where });
    return undefined;
  }, null, null, warnings);
  if (!tables) warnings.push(pars.length ? 'Nenhuma tabela de texto (ARMP) foi encontrada nos pacotes .par.' : 'Nenhum pacote .par de texto encontrado.');
  return {
    units: [...units.values()],
    info: { pars, tables, note: 'Textos das tabelas ARMP (menus, itens, missões, legendas). As fontes não têm acentos: eles são removidos ao gravar.' },
    warnings,
  };
}

async function apply(ctx, lookup, opts = {}) {
  const warnings = [];
  let translated = 0;
  const perPar = new Map();
  let loose = 0;
  const { open } = walk(ctx, (u) => {
    const t = lookup(u.text);
    if (t === undefined || t === null || t === '') return undefined;
    translated++;
    return opts.keepAccents ? t : stripAccents(t);
  }, (rel, par, e, nb) => {
    if (!perPar.has(rel)) perPar.set(rel, { par, repl: new Map() });
    perPar.get(rel).repl.set(e.index, nb);
  }, (rel, nb) => { ctx.writeFile(rel, nb); loose++; }, warnings);
  try {
    for (const [rel, { par, repl }] of perPar) {
      const rec = (ctx.manifest.patched || {})[ctx.norm(rel)];
      const origSize = rec ? rec.size : fs.statSync(ctx.abs(rel)).size;
      const plan = yk.parPlanAppend(par, origSize, repl);
      par.close();
      ctx.patchInPlace(rel, { regions: plan.regions, appends: plan.appends });
    }
  } finally { open.forEach(p => p.close()); }
  if (!perPar.size && !loose) warnings.push('Nada foi gravado: nenhuma tradução corresponde aos textos do jogo.');
  return { translated, warnings, files: perPar.size + loose };
}

module.exports = {
  id: 'yakuza', name: 'Ryu Ga Gotoku / Yakuza', mode: 'files',
  owns: [/\.par$/i, LOOSE_ARMP],
  detect, extract, apply,
};
