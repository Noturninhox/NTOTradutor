'use strict';
// Falcom / Trails (motor de Kuro no Kiseki: Trails through Daybreak e jogos seguintes).
// Lê scripts de cena (.dat "#scp") e tabelas (.tbl "#TBL") soltos nas pastas script*/table*.
const path = require('path');
const fc = require('../formats/falcom');
const { stripAccents } = require('../formats/atlus');

const DIRS = /(^|\/)(script|scena|table|text)[^/]*\//i;
const EN_DIR = /(^|\/)(script|scena|table|text)[^/]*_(en|us|eng)\//i;
const OTHER_LANG = /(^|\/)(script|scena|table|text)[^/]*_(ja|jp|zh|tc|sc|kr|ko|fr|de)\//i;

function files(ctx) {
  const all = ctx.list('', { recursive: true, filter: f => /\.(dat|tbl)$/i.test(f) && DIRS.test(f) && !/NTO_Tradutor_Backup/i.test(f) });
  const hasEn = all.some(f => EN_DIR.test(f));
  return hasEn ? all.filter(f => !OTHER_LANG.test(f) && (EN_DIR.test(f) || !/_[a-z]{2}\//i.test(f))) : all;
}

function detect(ctx) {
  const list = files(ctx);
  let ok = 0, enc = 0;
  for (const f of list.slice(0, 40)) {
    try {
      const b = ctx.readFile(f);
      if (fc.isDat(b) || fc.isTbl(b)) ok++; else if (fc.isEncrypted(b)) enc++;
    } catch { /* ignora */ }
    if (ok >= 3) break;
  }
  const pac = ctx.list('', { recursive: true, filter: f => /\.pac$/i.test(f) }).length;
  if (!ok && !enc) return null;
  return {
    score: ok ? 94 : 50,
    label: 'Falcom / Trails (motor Kuro)',
    details: ok ? `${list.length} arquivo(s) de script/tabela` : 'arquivos criptografados (não suportado)',
    pac,
  };
}

function walk(ctx, onText, onFile, warnings) {
  let scanned = 0, encrypted = 0;
  for (const rel of files(ctx)) {
    let b;
    try { b = ctx.readFile(rel); } catch { continue; }
    if (fc.isEncrypted(b)) { encrypted++; continue; }
    if (!fc.isDat(b) && !fc.isTbl(b)) continue;
    scanned++;
    try {
      const nb = fc.replace(b, (text, r) => onText({ text, where: rel, table: r.table }));
      if (nb && onFile) onFile(rel, nb);
    } catch (e) { warnings.push(`${rel}: ${e.message}`); }
  }
  if (encrypted) warnings.push(`${encrypted} arquivo(s) estão criptografados (versões CLE de Kuro 2/Kai/Sora) e foram ignorados.`);
  return scanned;
}

// textos de verdade (fora nomes internos como "chr001", "EV_01_00" ou "#E_0")
function looksLikeText(s) {
  const plain = s.replace(/#-?\d*[A-Za-z]+(\[[^\]]*\]|_-?\d+)*/g, '').trim();
  if (!/\p{L}/u.test(plain)) return false;
  if (/^[\x21-\x7E]+$/.test(plain)) {
    if (/[_/\\]|\.[a-z0-9]{2,4}$/i.test(plain)) return false;
    if (/^[a-z0-9-]+$/.test(plain)) return false;
    if (/^[A-Z0-9]+$/.test(plain) && /\d/.test(plain)) return false;
  }
  return true;
}

async function extract(ctx) {
  const warnings = [];
  const units = new Map();
  const scanned = walk(ctx, (u) => {
    if (!looksLikeText(u.text)) return undefined;
    if (!units.has(u.text)) units.set(u.text, { key: u.text, text: u.text, kind: 'falcom', group: u.table || 'Cenas (scripts)', file: u.where });
    return undefined;
  }, null, warnings);
  if (!scanned) {
    const pac = ctx.list('', { recursive: true, filter: f => /\.pac$/i.test(f) }).length;
    warnings.push(pac ? 'Os textos deste jogo estão dentro de pacotes .pac, que ainda não são suportados. Se você tiver as pastas script/table extraídas, coloque-as na pasta do jogo.' : 'Nenhum script (.dat) ou tabela (.tbl) encontrado.');
  }
  return { units: [...units.values()], info: { files: scanned, note: 'Acentos são removidos ao gravar (a fonte do jogo pode não ter esses caracteres).' }, warnings };
}

async function apply(ctx, lookup, opts = {}) {
  const warnings = [];
  let translated = 0, written = 0;
  walk(ctx, (u) => {
    const t = lookup(u.text);
    if (t === undefined || t === null || t === '') return undefined;
    translated++;
    return opts.keepAccents ? t : stripAccents(t);
  }, (rel, nb) => { ctx.writeFile(rel, nb); written++; }, warnings);
  if (!written) warnings.push('Nada foi gravado: nenhuma tradução corresponde aos textos do jogo.');
  return { translated, warnings, files: written };
}

module.exports = {
  id: 'falcom', name: 'Falcom / Trails', mode: 'files',
  owns: [/(^|\/)(script|scena|table|text)[^/]*\/.*\.(dat|tbl)$/i],
  detect, extract, apply,
};
