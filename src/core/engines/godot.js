'use strict';
// Godot Engine (3.x e 4.x). Lê o pacote do jogo (.pck separado ou embutido no .exe) ou um
// projeto solto (project.godot) e traduz: textos de cenas e recursos (binários e em texto),
// traduções compiladas (.translation), scripts .gd, Dialogic (.dtl), Dialogue Manager
// (.dialogue) e JSON (inclui Ink). No .pck os arquivos traduzidos vão para o fim do pacote e
// só o diretório muda; o backup guarda só esses trechos.
const path = require('path');
const fs = require('../fsx');
const gd = require('../formats/godot');

const MAX_FILE = 24 * 1024 * 1024;
const WANT = /\.(scn|res|tscn|tres|translation|gd|dtl|dialogue|json)$/i;

// ---------- filtros: o que é texto de verdade ----------
const PATHLIKE = /^(res|user|uid|http|https):\/\/|\.(png|jpe?g|webp|svg|ogg|wav|mp3|tscn|scn|tres|res|gd|json|ttf|otf|import|shader|gdshader|txt)$/i;
function isText(s) {
  if (!s || s.length > 20000) return false;
  const t = s.trim();
  if (!/\p{L}/u.test(t)) return false;
  if (PATHLIKE.test(t)) return false;
  if (/^[A-Z0-9_.]+$/.test(t) && /[_.]|\d/.test(t)) return false;          // MENU_START (chave de tradução)
  if (/^[a-z0-9_]+$/.test(t) && /_|\d/.test(t)) return false;              // nome_interno
  if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(t)) return false;                   // camelCase
  if (/^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+$/.test(t)) return false;          // PascalCase
  if (/^#?[0-9a-f]{6,8}$/i.test(t)) return false;                          // cor
  return true;
}
// scripts: só frases (evita mexer em strings usadas como código)
function isScriptText(s) {
  if (!isText(s.value)) return false;
  if (s.prefix) return false;
  if (gd.GD_CODE_CONTEXT.test(s.before)) return false;
  const t = s.value.trim();
  if (/^[\w./-]+$/.test(t) && !/^[A-Z][a-z]+[.!?]?$/.test(t)) return false;
  const words = t.split(/\s+/).filter(w => /\p{L}/u.test(w)).length;
  return words >= 2 || /[.!?…:]$/.test(t);
}

function kindOf(p, head) {
  const ext = path.extname(p).toLowerCase();
  if (ext === '.scn' || ext === '.res' || ext === '.translation') return 'rsrc';
  if (ext === '.tscn' || ext === '.tres') {
    if (head.startsWith('RSRC')) return 'rsrc';
    return 'tres';
  }
  if (ext === '.gd') return head.startsWith('GDSC') ? 'gdc' : 'gd';
  if (ext === '.dtl') return 'dtl';
  if (ext === '.dialogue') return 'dialogue';
  if (ext === '.json') return 'json';
  return null;
}

function skipPath(p) {
  if (/(^|\/)\.godot\/imported\//.test(p) && !/\.translation$/i.test(p)) return true;
  if (/(^|\/)(addons\/[^/]+\/(?!.*(dialog|dialogue|timeline))|\.import\/|android\/|ios\/)/i.test(p) && !/\.(dtl|dialogue)$/i.test(p)) return true;
  return false;
}

function groupOf(p, kind) {
  if (kind === 'gd') return 'Scripts';
  if (kind === 'dtl' || kind === 'dialogue') return 'Diálogos';
  if (/\.translation$/i.test(p)) return 'Traduções do jogo';
  const top = p.replace(/^\.godot\/exported\/[^/]+\//, '').split('/');
  return top.length > 1 ? top[0] : 'Cenas';
}

// Processa um arquivo. onText({text, where, group, script}) -> texto novo | undefined
function processFile(p, buf, onText) {
  const head = buf.toString('latin1', 0, 12);
  const kind = kindOf(p, head);
  if (!kind || kind === 'gdc') return { kind, out: null };
  const where = p, group = groupOf(p, kind);
  const call = (text, extra = {}) => onText({ text, where, group, ...extra });
  if (kind === 'rsrc') {
    if (!head.startsWith('RSRC')) return { kind, out: null };
    const out = gd.rsrcReplace(buf, (t) => (isText(t) ? call(t) : undefined));
    return { kind, out };
  }
  const src = buf.toString('utf8');
  let out = null;
  if (kind === 'tres') {
    out = gd.tresReplace(src, (t) => call(t), (s) => (gd.TEXT_KEY.test(s.key || '') || (s.dictKey && gd.TEXT_KEY.test(s.dictKey))) && isText(s.value));
  } else if (kind === 'gd') {
    out = gd.gdReplace(src, (t) => call(t, { script: true }), isScriptText);
  } else if (kind === 'dtl' || kind === 'dialogue') {
    out = gd.dialogReplace(src, kind, (t) => (isText(t) ? call(t) : undefined));
  } else if (kind === 'json') {
    out = gd.jsonReplace(src, (t) => call(t), (s) => isText(s.value) && (s.ink || gd.TEXT_KEY.test(s.key || '') || (/\s/.test(s.value.trim()) && s.value.trim().split(/\s+/).length >= 2))).out;
  }
  return { kind, out: out === null ? null : Buffer.from(out, 'utf8') };
}

// ---------- fontes: .pck / .exe com pacote embutido / projeto solto ----------
function pckSources(ctx) {
  const root = ctx.list('', { recursive: false });
  const cands = root.filter(f => /\.(pck|exe)$/i.test(f) || /\.(x86_64|x86_32|arm64)$/i.test(f));
  const out = [];
  for (const rel of cands) {
    try {
      const p = new gd.PckFile(ctx.abs(rel), { overlay: ctx.patchedRegions(rel), size: originalSize(ctx, rel) });
      out.push({ rel, pck: p });
    } catch { /* não é pacote Godot */ }
  }
  return out;
}
function originalSize(ctx, rel) {
  const rec = (ctx.manifest.patched || {})[ctx.norm(rel)];
  return rec ? rec.size : fs.statSync(ctx.abs(rel)).size;
}

function looseFiles(ctx) {
  if (!ctx.exists('project.godot')) return [];
  return ctx.list('', { recursive: true, filter: f => WANT.test(f) && !/NTO_Tradutor_Backup/i.test(f) && !skipPath(f) });
}

function detect(ctx) {
  const srcs = pckSources(ctx);
  srcs.forEach(s => s.pck.close());
  const loose = ctx.exists('project.godot');
  if (!srcs.length && !loose) return null;
  const v = srcs[0] ? srcs[0].pck.godot : null;
  return {
    score: 95,
    label: v ? `Godot ${v}` : 'Godot (projeto)',
    details: srcs.length ? `pacote: ${srcs.map(s => s.rel).join(', ')}` : 'arquivos do projeto',
  };
}

function walk(ctx, onText, sink, warnings) {
  const stats = { files: 0, gdc: 0, rscc: 0 };
  const srcs = pckSources(ctx);
  try {
    for (const { rel, pck } of srcs) {
      const repl = new Map();
      for (const e of pck.entries) {
        if (e.flags & 3) continue; // criptografado ou removido
        if (!WANT.test(e.path) || skipPath(e.path) || e.size > MAX_FILE) continue;
        let buf;
        try { buf = pck.read(e); } catch { continue; }
        stats.files++;
        try {
          const r = processFile(e.path, buf, onText);
          if (r.kind === 'gdc') stats.gdc++;
          if (r.out) repl.set(e.index, r.out);
        } catch (err) {
          if (/RSCC/.test(err.message)) stats.rscc++;
          else warnings.push(`${e.path}: ${err.message}`);
        }
      }
      if (sink && repl.size) sink.pck(rel, pck, repl);
    }
    for (const rel of looseFiles(ctx)) {
      let buf;
      try { buf = ctx.readFile(rel); } catch { continue; }
      if (buf.length > MAX_FILE) continue;
      stats.files++;
      try {
        const r = processFile(rel, buf, onText);
        if (r.kind === 'gdc') stats.gdc++;
        if (r.out && sink) sink.file(rel, r.out);
      } catch (err) { warnings.push(`${rel}: ${err.message}`); }
    }
  } finally { srcs.forEach(s => s.pck.close()); }
  if (stats.gdc) warnings.push(`${stats.gdc} script(s) estão compilados (.gdc); textos escritos direto nesses scripts ainda não são lidos.`);
  if (stats.rscc) warnings.push(`${stats.rscc} recurso(s) estão comprimidos (RSCC) e foram ignorados.`);
  return stats;
}

async function extract(ctx) {
  const warnings = [];
  const units = new Map();
  const stats = walk(ctx, (u) => {
    if (!units.has(u.text)) {
      units.set(u.text, { key: u.text, text: u.text, kind: 'godot', group: u.group, file: u.where, selected: true });
    }
    return undefined;
  }, null, warnings);
  if (!stats.files) warnings.push('Nenhum arquivo de texto encontrado no pacote do jogo.');
  return {
    units: [...units.values()],
    info: { files: stats.files, note: 'Textos de cenas, diálogos, traduções do jogo e scripts. Se algo do jogo parar de funcionar, desmarque o grupo "Scripts" e grave de novo.' },
    warnings,
  };
}

async function apply(ctx, lookup) {
  const warnings = [];
  let translated = 0, files = 0;
  const pcks = [];
  walk(ctx, (u) => {
    const t = lookup(u.text);
    if (t === undefined || t === null || t === '') return undefined;
    translated++;
    return t;
  }, {
    pck: (rel, pck, repl) => {
      const plan = gd.pckPlanAppend(pck, originalSize(ctx, rel), repl);
      pcks.push({ rel, plan });
      files += repl.size;
    },
    file: (rel, out) => { ctx.writeFile(rel, out); files++; },
  }, warnings);
  for (const { rel, plan } of pcks) ctx.patchInPlace(rel, { regions: plan.regions, appends: plan.appends });
  if (!files) warnings.push('Nada foi gravado: nenhuma tradução corresponde aos textos do jogo.');
  return { translated, warnings, files };
}

module.exports = {
  id: 'godot', name: 'Godot', mode: 'files',
  owns: [/\.pck$/i, /(^|\/)project\.godot$/i, /\.(tscn|tres|gd|dtl|dialogue)$/i],
  detect, extract, apply,
};
