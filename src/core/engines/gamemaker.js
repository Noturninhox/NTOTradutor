'use strict';
// GameMaker (data.win / game.unx / game.ios / game.droid)
const { readStrings, writeStrings } = require('../formats/gmdata');

const DATA_NAMES = ['data.win', 'game.unx', 'game.ios', 'game.droid', 'assets/game.unx'];

function dataFile(ctx) {
  for (const n of DATA_NAMES) if (ctx.exists(n)) return n;
  const win = ctx.list('', { recursive: false }).find(f => /\.win$/i.test(f));
  return win || null;
}

function detect(ctx) {
  const f = dataFile(ctx);
  if (!f) return null;
  return { score: 95, details: `Arquivo de dados: ${f}` };
}

// Decide se uma string do jogo parece texto para o jogador (e não nome interno, caminho ou código).
function looksLikeText(s) {
  if (s.length < 2 || s.length > 4000) return false;
  if (!/\p{L}/u.test(s)) return false;
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(s)) {
    // palavra única: só aceita se começar com maiúscula e não tiver _ nem número (ex.: "Sim", "Continuar")
    return /^\p{Lu}\p{Ll}{1,15}$/u.test(s) && !/^(True|False|None|Null|Default|Arial|Main|Init|Create|Step|Draw|Other|Alarm|Room|Object|Sprite|Sound|Font|Path|Script|Shader|Timeline|Sequence)$/.test(s);
  }
  if (/^(gml_|obj_|spr_|scr_|snd_|rm_|bg_|fnt_|sh_|seq_|tl_|path_|@@|__|\$)/i.test(s)) return false;
  if (/^[\w./\\-]+\.[a-z0-9]{2,5}$/i.test(s)) return false;          // arquivo
  if (/^(https?:|www\.|[a-z]:\\)/i.test(s)) return false;
  if (/^[\w.-]+[/\\][\w./\\-]*$/.test(s)) return false;              // caminho
  if (/^[#0-9a-f]{6,}$/i.test(s)) return false;
  if (/[{};]\s*$/.test(s) && /\b(var|function|return|if)\b/.test(s)) return false;
  if (/^[A-Z0-9_]+$/.test(s)) return false;                          // CONSTANTE
  if (!/\s/.test(s) && /[a-z][A-Z]|_/.test(s)) return false;         // camelCase / snake_case
  return true;
}

async function extract(ctx) {
  const f = dataFile(ctx);
  const { strings, isYYC } = readStrings(ctx.readFile(f));
  const warnings = [];
  if (isYYC) warnings.push('Este jogo foi compilado com YYC: os textos que ficam dentro do executável não podem ser alterados. Se os diálogos estiverem em arquivos externos (pasta do jogo), eles aparecem no modo "Arquivos de texto".');
  const units = new Map();
  for (const s of strings) {
    if (!/\p{L}/u.test(s.text)) continue;
    if (!units.has(s.text)) {
      units.set(s.text, { key: s.text, text: s.text, kind: 'generic', group: 'Textos do jogo', file: f, selected: looksLikeText(s.text) });
    }
  }
  return { units: [...units.values()].filter(u => u.selected || u.text.length > 3), info: { file: f, total: strings.length, isYYC }, warnings };
}

async function apply(ctx, lookup) {
  const f = dataFile(ctx);
  const buf = ctx.readFile(f);
  const { strings } = readStrings(buf);
  const rep = new Map();
  for (const s of strings) {
    const t = lookup(s.text);
    if (t !== undefined && t !== s.text) rep.set(s.index, t);
  }
  if (rep.size) ctx.writeFile(f, writeStrings(buf, rep));
  return { translated: rep.size, warnings: [] };
}

module.exports = { id: 'gamemaker', name: 'GameMaker', mode: 'files', detect, extract, apply, looksLikeText };
