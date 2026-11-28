'use strict';
// Atlus / Persona (Persona 3 Portable, Persona 4 Golden, Persona 5 Royal e outros da Atlus
// que usam pacotes CRI .cpk com scripts .bf/.bmd). Lê as falas, escolhas e nomes, e grava
// a tradução dentro do próprio .cpk (os arquivos novos vão para o fim do pacote e o índice
// passa a apontar para eles; o backup guarda só o índice original, não o pacote inteiro).
const path = require('path');
const fs = require('../fsx');
const { CpkFile, planAppend } = require('../formats/cpk');
const atlus = require('../formats/atlus');

const TEXT_EXT = /\.(bf|bmd|pak|bin|arc|pac)$/i;
const CONTAINER_EXT = /\.(pak|bin|arc|pac)$/i;
const MAX_CONTAINER = 12 * 1024 * 1024;
// pacotes de outros idiomas que não devem ser lidos (o jogo usa o do idioma escolhido)
const OTHER_LANG = /(^|[\\/])(jp|ja|jpn|fr|de|it|es|sp|zh|tc|sc|ch|cn|kr|ko)\.cpk$|_(j|jp|f|fr|g|de|i|it|s|es|c|zh|k|kr)\.cpk$/i;
const EN_LANG = /(^|[\\/])(en|e|eng)\.cpk$|_(e|en)\.cpk$/i;
const KNOWN_EXE = /^(P5R|P4G|P3P|P5|P3R|SMT\w*|Catherine\w*)\.exe$/i;

function cpkFiles(ctx) {
  return ctx.list('', { recursive: true, filter: f => /\.cpk$/i.test(f) && !/NTO_Tradutor_Backup/i.test(f) && f.split('/').length <= 4 });
}

function chooseCpks(all) {
  // se houver pacote de inglês (EN.CPK, data_e.cpk), os de outros idiomas ficam de fora
  const hasEn = all.some(f => EN_LANG.test(f));
  return hasEn ? all.filter(f => !OTHER_LANG.test(f)) : all;
}

function openCpk(ctx, rel) {
  const overlay = ctx.patchedRegions(rel);
  return new CpkFile(ctx.abs(rel), { overlay });
}

function detect(ctx) {
  const cpks = cpkFiles(ctx);
  if (!cpks.length) return null;
  const root = ctx.list('', { recursive: false });
  const exe = root.find(f => KNOWN_EXE.test(f));
  let scripts = 0;
  for (const rel of cpks.slice(0, 8)) {
    try {
      const c = openCpk(ctx, rel);
      try { scripts += c.entries.filter(e => /\.(bf|bmd)$/i.test(e.path)).length; } finally { c.close(); }
    } catch { /* não é CPK com TOC */ }
    if (scripts) break;
  }
  if (!scripts && !exe) return null;
  return {
    score: scripts ? 95 : 60,
    label: exe ? `Atlus / Persona (${exe.replace(/\.exe$/i, '')})` : 'Atlus (CRI .cpk)',
    details: `${cpks.length} pacote(s) .cpk`,
  };
}

// Percorre todos os textos. onText(unit) -> texto novo ou undefined.
// onFile(cpkRel, cpk, entry, newBuf) recebe cada arquivo alterado; os CPKs abertos ficam em `open`.
function walk(ctx, opts, onText, onFile, warnings) {
  const files = chooseCpks(cpkFiles(ctx));
  let scanned = 0;
  const open = [];
  for (const rel of files) {
    let cpk;
    try { cpk = openCpk(ctx, rel); } catch (e) { warnings.push(`${rel}: ${e.message}`); continue; }
    open.push(cpk);
    try {
      for (const e of cpk.entries) {
        if (!TEXT_EXT.test(e.path)) continue;
        if (CONTAINER_EXT.test(e.path) && e.extractSize > MAX_CONTAINER) continue;
        let buf;
        try { buf = cpk.read(e); } catch (err) { warnings.push(`${rel}/${e.path}: ${err.message}`); continue; }
        scanned++;
        let nb = null;
        try { nb = atlus.processAny(buf, `${path.basename(rel)}/${e.path}`, onText); }
        catch (err) { warnings.push(`${rel}/${e.path}: ${err.message}`); continue; }
        if (nb && onFile) onFile(rel, cpk, e, nb);
      }
    } catch (err) { warnings.push(`${rel}: ${err.message}`); }
  }
  if (!onFile) { open.forEach(c => c.close()); open.length = 0; }
  return { files, scanned, open };
}

async function extract(ctx, opts = {}) {
  const warnings = [];
  const units = new Map();
  const { files, scanned } = walk(ctx, opts, (u) => {
    if (!/\p{L}{2,}/u.test(u.text.replace(/\[[FC]:[^\]]*\]/g, ''))) return undefined;
    if (!units.has(u.text)) {
      units.set(u.text, {
        key: u.text, text: u.text, kind: 'atlus',
        group: u.kind === 'name' ? 'Nomes' : u.kind === 'choice' ? 'Escolhas' : (u.where.split('/')[1] || 'Textos'),
        file: u.where,
      });
    }
    return undefined;
  }, null, warnings);
  if (!files.length) warnings.push('Nenhum pacote .cpk encontrado.');
  else if (!units.size) warnings.push('Nenhum texto encontrado nos pacotes .cpk (o jogo pode usar outro formato).');
  return {
    units: [...units.values()],
    info: { cpks: files, scripts: scanned, note: 'As fontes desses jogos não têm acentos: eles são removidos automaticamente ao gravar.' },
    warnings,
  };
}

async function apply(ctx, lookup, opts = {}) {
  const warnings = [];
  const keepAccents = !!opts.keepAccents;
  let translated = 0;
  const perCpk = new Map(); // rel -> {cpk, repl: Map(index, buf)}
  const onFile = (rel, cpk, entry, nb) => {
    if (!perCpk.has(rel)) perCpk.set(rel, { cpk, repl: new Map() });
    perCpk.get(rel).repl.set(entry.index, nb);
  };
  const { open } = walk(ctx, opts, (u) => {
    const t = lookup(u.text);
    if (t === undefined || t === null || t === '') return undefined;
    translated++;
    let out = keepAccents ? t : atlus.stripAccents(t);
    // nomes de falantes não podem ter quebra de linha
    if (u.kind === 'name') out = out.replace(/\n/g, ' ');
    return out;
  }, onFile, warnings);
  try {
    for (const [rel, { cpk, repl }] of perCpk) {
      const rec = (ctx.manifest.patched || {})[ctx.norm(rel)];
      const origSize = rec ? rec.size : fs.statSync(ctx.abs(rel)).size;
      const plan = planAppend(cpk, origSize, repl);
      cpk.close();
      ctx.patchInPlace(rel, { regions: plan.regions, appends: plan.appends });
    }
  } finally { open.forEach(c => c.close()); }
  if (!perCpk.size) warnings.push('Nada foi gravado: nenhuma fala traduzida corresponde aos textos do jogo.');
  return { translated, warnings, files: perCpk.size };
}

module.exports = {
  id: 'persona', name: 'Atlus / Persona', mode: 'files',
  owns: [/\.cpk$/i],
  detect, extract, apply,
};
