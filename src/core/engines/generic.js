'use strict';
// Modo universal: encontra arquivos de texto/idioma soltos na pasta do jogo (JSON, CSV, PO, INI, XML, TXT, YAML…)
// Serve para Godot, GameMaker (arquivos incluídos), Unity (StreamingAssets), jogos próprios e muitos outros.
const path = require('path');

const EXT = /\.(json|csv|tsv|txt|xml|ini|po|yaml|yml|lang|properties|loc|strings)$/i;
const HINT_DIR = /(^|\/)(lang|langs|language|languages|locale|locales|localization|localisation|loc|i18n|l10n|text|texts|strings|dialog|dialogs|dialogue|dialogues|story|stories|scenario|scenarios|translation|translations|messages|StreamingAssets|data)(\/|$)/i;
const HINT_NAME = /(lang|locali[sz]ation|i18n|dialog|dialogue|story|script|text|strings|messages|subtitle|quest|en|english|eng|en[-_]us|default)\.[a-z]+$/i;
const SKIP = /(^|\/)(NTO_Tradutor_Backup|BepInEx|MelonLoader|node_modules|\.git|renpy|lib|_CommonRedist|Engine\/Binaries|Plugins|MonoBleedingEdge|D3D12|swiftshader|locales\/[a-z-]+\.pak)(\/|$)/i;
const SKIP_NAME = /(package(-lock)?\.json|manifest\.json|steam_appid\.txt|LICENSE|license|credits|THIRD|readme|changelog|version|config\.json|settings\.json|tsconfig|\.deps\.json|runtimeconfig|appxmanifest|unins\d*|eula)/i;

function looksLikeText(s) {
  if (typeof s !== 'string') return false;
  const t = s.trim();
  if (t.length < 2 || t.length > 5000) return false;
  if (!/\p{L}/u.test(t)) return false;
  if (/^(https?:|www\.|[a-z]:\\|#[0-9a-f]{3,8}$)/i.test(t)) return false;
  if (/^[\w./\\-]+\.(png|jpe?g|webp|gif|bmp|ogg|mp3|wav|ttf|otf|json|txt|csv|xml|tscn|tres|gd|lua|js|cs|prefab|mat|asset|ini|dll|exe|mp4|webm)$/i.test(t)) return false;
  if (/^[A-Za-z_][\w]*$/.test(t)) return /^\p{Lu}\p{Ll}{1,15}[.!?]?$/u.test(t) && t.length >= 3; // palavra solta tipo "Continuar"
  if (/^[\w-]+([./][\w-]+)+$/.test(t)) return false;           // ids tipo ui.menu.start / pasta/arquivo
  if (/^[A-Z0-9_ ]+$/.test(t) && !/\s/.test(t)) return false;
  if (/^[-+]?\d[\d.,:e+-]*$/i.test(t)) return false;
  return true;
}

// ---------- CSV ----------
function parseCsv(text, delim) {
  const rows = []; let row = []; let cell = ''; let q = false; let quotedCell = false;
  const qmap = [];
  let rowQ = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"' && cell === '') { q = true; quotedCell = true; }
    else if (c === delim) { row.push(cell); rowQ.push(quotedCell); cell = ''; quotedCell = false; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rowQ.push(quotedCell); rows.push(row); qmap.push(rowQ); row = []; rowQ = []; cell = ''; quotedCell = false;
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rowQ.push(quotedCell); rows.push(row); qmap.push(rowQ); }
  return { rows, qmap };
}
function writeCsv(rows, qmap, delim, nl) {
  return rows.map((r, ri) => r.map((c, ci) => {
    const need = (qmap[ri] && qmap[ri][ci]) || c.includes(delim) || c.includes('"') || /[\r\n]/.test(c);
    return need ? `"${c.replace(/"/g, '""')}"` : c;
  }).join(delim)).join(nl);
}
const LANG_COL = /^(en|eng|english|en[-_]us|en[-_]gb|text|texto|value|source|original|default|string)$/i;

// ---------- handlers por formato ----------
// Cada um: process(text, visit) -> novo texto. visit(str) devolve tradução ou undefined.
const FORMATS = {
  json(src, visit) {
    const data = JSON.parse(src.replace(/^\uFEFF/, ''));
    let changed = false;
    const walk = (v) => {
      if (Array.isArray(v)) { v.forEach((x, i) => { if (typeof x === 'string') { const r = looksLikeText(x) ? visit(x) : undefined; if (r !== undefined) { v[i] = r; changed = true; } } else walk(x); }); }
      else if (v && typeof v === 'object') {
        for (const k of Object.keys(v)) {
          const x = v[k];
          if (typeof x === 'string') {
            if (/^(id|key|name_id|type|file|path|image|img|sprite|sound|audio|bgm|se|icon|font|scene|event|flag|var|variable|tag|class|style|anim|animation|color|label_id)$/i.test(k)) continue;
            const r = looksLikeText(x) ? visit(x) : undefined;
            if (r !== undefined) { v[k] = r; changed = true; }
          } else walk(x);
        }
      }
    };
    walk(data);
    if (!changed) return src;
    const indent = (/^\s*[[{]\s*\n(\s+)/.exec(src) || [])[1];
    return JSON.stringify(data, null, indent || (src.includes('\n') ? 2 : undefined));
  },
  csv(src, visit, delim = ',') {
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    const { rows, qmap } = parseCsv(src.replace(/^\uFEFF/, ''), delim);
    if (rows.length < 2) return src;
    const header = rows[0].map(h => h.trim());
    let col = header.findIndex(h => LANG_COL.test(h));
    if (col < 0) {
      // coluna com mais texto "de verdade"
      let best = -1, bestScore = 0;
      for (let c = 0; c < header.length; c++) {
        const score = rows.slice(1, 200).filter(r => looksLikeText(r[c] || '') && /\s/.test(r[c] || '')).length;
        if (score > bestScore) { best = c; bestScore = score; }
      }
      col = best;
    }
    if (col < 0) return src;
    let changed = false;
    for (let i = 1; i < rows.length; i++) {
      const v = rows[i][col];
      if (v && looksLikeText(v)) { const r = visit(v); if (r !== undefined) { rows[i][col] = r; changed = true; } }
    }
    return changed ? (src.startsWith('\uFEFF') ? '\uFEFF' : '') + writeCsv(rows, qmap, delim, nl) + (/\r?\n$/.test(src) ? nl : '') : src;
  },
  tsv(src, visit) { return FORMATS.csv(src, visit, '\t'); },
  po(src, visit) {
    // msgid "..."  msgstr "..."  (com continuação em várias linhas)
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    const lines = src.split(/\r?\n/);
    const out = [];
    const unq = (s) => JSON.parse(s.replace(/^\s*/, ''));
    for (let i = 0; i < lines.length; i++) {
      if (/^msgid\s+"/.test(lines[i])) {
        let id = unq(lines[i].replace(/^msgid\s+/, ''));
        out.push(lines[i]);
        while (i + 1 < lines.length && /^\s*"/.test(lines[i + 1])) { id += unq(lines[i + 1]); out.push(lines[++i]); }
        if (i + 1 < lines.length && /^msgstr\s+"/.test(lines[i + 1])) {
          let str = unq(lines[++i].replace(/^msgstr\s+/, ''));
          const strLines = [lines[i]];
          while (i + 1 < lines.length && /^\s*"/.test(lines[i + 1])) { str += unq(lines[i + 1]); strLines.push(lines[++i]); }
          const source = str || id;
          const r = id && looksLikeText(source) ? visit(source) : undefined;
          if (r !== undefined) out.push(`msgstr ${JSON.stringify(r)}`); else out.push(...strLines);
        }
        continue;
      }
      out.push(lines[i]);
    }
    return out.join(nl);
  },
  kv(src, visit) {
    // ini / properties / lang / yaml simples / txt chave=valor
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    return src.split(/\r?\n/).map(line => {
      if (/^\s*([#;\[]|\/\/|-{3})/.test(line)) return line;
      const m = /^(\s*[^=:\t]+?\s*[=:\t]\s*)(["']?)(.*?)\2(\s*)$/.exec(line);
      if (!m || !m[3] || !looksLikeText(m[3])) return line;
      const r = visit(m[3].replace(/\\n/g, '\n'));
      return r === undefined ? line : m[1] + m[2] + r.replace(/\n/g, '\\n') + m[2] + m[4];
    }).join(nl);
  },
  txt(src, visit) {
    const lines = src.split(/\r?\n/).filter(l => l.trim());
    const kvLines = lines.filter(l => /^\s*[\w.\- ]{1,60}\s*[=:\t]\s*\S/.test(l)).length;
    if (lines.length && kvLines / lines.length > 0.6) return FORMATS.kv(src, visit);
    const nl = src.includes('\r\n') ? '\r\n' : '\n';
    return src.split(/\r?\n/).map(line => {
      if (!line.trim() || !looksLikeText(line)) return line;
      const lead = line.slice(0, line.length - line.trimStart().length);
      const r = visit(line.trim());
      return r === undefined ? line : lead + r;
    }).join(nl);
  },
  xml(src, visit) {
    let out = src.replace(/>([^<>]+)</g, (whole, inner) => {
      const t = inner.trim();
      if (!t || !looksLikeText(decodeXml(t))) return whole;
      const r = visit(decodeXml(t));
      return r === undefined ? whole : '>' + inner.replace(t, encodeXml(r)) + '<';
    });
    out = out.replace(/\b(text|value|caption|title|label|tooltip|description)="([^"]*)"/gi, (whole, k, v) => {
      const d = decodeXml(v);
      if (!looksLikeText(d)) return whole;
      const r = visit(d);
      return r === undefined ? whole : `${k}="${encodeXml(r).replace(/"/g, '&quot;')}"`;
    });
    return out;
  },
};
const decodeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const encodeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function formatOf(f) {
  const ext = path.extname(f).slice(1).toLowerCase();
  if (ext === 'json') return 'json';
  if (ext === 'csv') return 'csv';
  if (ext === 'tsv') return 'tsv';
  if (ext === 'po') return 'po';
  if (ext === 'xml') return 'xml';
  if (ext === 'txt' || ext === 'loc') return 'txt';
  return 'kv';
}

function candidates(ctx, exclude = []) {
  return ctx.list('', { recursive: true, filter: f => EXT.test(f) && !SKIP.test(f) && !SKIP_NAME.test(path.posix.basename(f)) && !exclude.some(re => re.test(f)) })
    .filter(f => { try { const st = require('../fsx').statSync(ctx.originalPath(f)); return st.size > 0 && st.size < 30 * 1024 * 1024; } catch { return false; } })
    .slice(0, 3000);
}

function detect(ctx, opts = {}) {
  const c = candidates(ctx, opts.exclude).filter(f => HINT_DIR.test(f) || HINT_NAME.test(f));
  if (!c.length) return null;
  return { score: 20, label: 'Arquivos de texto do jogo', details: `${c.length} arquivo(s) de texto/idioma encontrados` };
}

function decodeBuf(b) {
  if (b[0] === 0xff && b[1] === 0xfe) return { text: b.toString('utf16le').slice(1), enc: 'utf16le', bom: true };
  return { text: b.toString('utf8'), enc: 'utf8', bom: b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf };
}
function encodeBuf(text, enc, bom) {
  if (enc === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const t = text.replace(/^\uFEFF/, '');
  return Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(t, 'utf8')]);
}

async function extract(ctx, opts = {}) {
  const units = new Map();
  const warnings = [];
  const files = [];
  for (const f of candidates(ctx, opts.exclude)) {
    let src;
    try { src = decodeBuf(ctx.readFile(f)).text; } catch { continue; }
    if (src.includes('\u0000')) continue; // binário
    const found = [];
    try { FORMATS[formatOf(f)](src, (s) => { found.push(s); return undefined; }); } catch { continue; }
    if (!found.length) continue;
    const hinted = HINT_DIR.test(f) || HINT_NAME.test(f);
    const selected = (opts.genericFiles ? opts.genericFiles.includes(f) : hinted) && found.length >= 1;
    files.push({ file: f, count: found.length, selected });
    for (const s of found) {
      const k = s;
      if (!units.has(k)) units.set(k, { key: k, text: s, kind: 'generic', group: f, file: f, selected });
      else if (selected) units.get(k).selected = true;
    }
  }
  return { units: [...units.values()], info: { files }, warnings };
}

async function apply(ctx, lookup, opts = {}) {
  let n = 0;
  const allowed = opts.genericFiles ? new Set(opts.genericFiles) : null;
  for (const f of candidates(ctx, opts.exclude)) {
    if (allowed && !allowed.has(f)) continue;
    let dec;
    try { dec = decodeBuf(ctx.readFile(f)); } catch { continue; }
    if (dec.text.includes('\u0000')) continue;
    let out;
    try { out = FORMATS[formatOf(f)](dec.text, (s) => { const t = lookup(s); if (t !== undefined) n++; return t; }); } catch { continue; }
    if (out !== dec.text) ctx.writeFile(f, encodeBuf(out, dec.enc, dec.bom));
  }
  return { translated: n, warnings: [] };
}

module.exports = { id: 'generic', name: 'Arquivos de texto (universal)', mode: 'files', detect, extract, apply, looksLikeText, FORMATS };
