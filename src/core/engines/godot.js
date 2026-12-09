'use strict';
// Godot Engine (3.x e 4.x). Lê o pacote do jogo (.pck separado ou embutido no .exe) ou um
// projeto solto (project.godot) e traduz: textos de cenas e recursos (binários e em texto),
// traduções compiladas (.translation), scripts .gd, Dialogic (.dtl), Dialogue Manager
// (.dialogue) e JSON (inclui Ink). No .pck os arquivos traduzidos vão para o fim do pacote e
// só o diretório muda; o backup guarda só esses trechos.
const path = require('path');
const fs = require('../fsx');
const gd = require('../formats/godot');
const po = require('../formats/gettext');

const MAX_FILE = 24 * 1024 * 1024;
const WANT = /\.(scn|res|tscn|tres|translation|gd|dtl|dialogue|json|po)$/i;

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
  if (/^[a-z]+$/.test(t)) return false;                                     // id ("sink", "rules")
  if (/^[\w.]+=[\w.]*$/.test(t)) return false;                              // tag ("font_size=64")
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
  // em .godot/imported só interessam traduções e diálogos importados (Dialogue Manager: x.dialogue-<hash>.tres)
  if (/(^|\/)\.godot\/imported\//.test(p) && !/\.translation$/i.test(p) && !/\.dialogue-[0-9a-f]+\.(tres|res)$/i.test(p)) return true;
  if (/(^|\/)(addons\/[^/]+\/(?!.*(dialog|dialogue|timeline))|\.import\/|android\/|ios\/)/i.test(p) && !/\.(dtl|dialogue)$/i.test(p)) return true;
  return false;
}

function groupOf(p, kind) {
  if (kind === 'gd') return 'Scripts';
  if (/\.dialogue-[0-9a-f]+\.(tres|res)$/i.test(p)) return 'Diálogos';
  if (kind === 'dtl' || kind === 'dialogue') return 'Diálogos';
  if (/\.translation$/i.test(p)) return 'Traduções do jogo';
  const top = p.replace(/^\.godot\/exported\/[^/]+\//, '').split('/');
  return top.length > 1 ? top[0] : 'Cenas';
}

// Processa um arquivo. onText({text, where, group, script}) -> texto novo | undefined
function processFile(p, buf, onText, orig = p) {
  const head = buf.toString('latin1', 0, 12);
  const kind = kindOf(p, head);
  if (!kind || kind === 'gdc') return { kind, out: null };
  const where = orig, group = groupOf(orig, kind);
  const call = (text, extra = {}) => onText({ text, where, group, ...extra });
  if (kind === 'rsrc') {
    if (!head.startsWith('RSRC')) return { kind, out: null };
    const out = gd.rsrcReplace(buf, (t) => (isText(t) ? call(t) : undefined));
    return { kind, out };
  }
  const src = buf.toString('utf8');
  let out = null;
  if (kind === 'tres') {
    out = gd.tresReplace(src, (t) => call(t), (s) => !/^(raw_text|source|code|script)$/.test(s.key || '') && gd.TEXT_KEY.test(s.key || '') && isText(s.value));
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
function pckSources(ctx, errors = []) {
  const root = ctx.list('', { recursive: false });
  const cands = root.filter(f => /\.(pck|exe)$/i.test(f) || /\.(x86_64|x86_32|arm64)$/i.test(f));
  const out = [];
  for (const rel of cands) {
    try {
      const p = new gd.PckFile(ctx.abs(rel), { overlay: ctx.patchedRegions(rel), size: originalSize(ctx, rel) });
      out.push({ rel, pck: p });
    } catch (e) {
      // é um pacote Godot, mas não deu para ler: mostra o motivo em vez de "motor não reconhecido"
      if (/\.pck$/i.test(rel) && !/não encontrado/.test(e.message)) errors.push(`${rel}: ${e.message}`);
    }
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
  const errors = [];
  const srcs = pckSources(ctx, errors);
  srcs.forEach(s => s.pck.close());
  const loose = ctx.exists('project.godot');
  if (!srcs.length && !loose && errors.length) return { score: 90, label: 'Godot', details: errors[0] };
  if (!srcs.length && !loose) return null;
  const v = srcs[0] ? srcs[0].pck.godot : null;
  return {
    score: 95,
    label: v ? `Godot ${v}` : 'Godot (projeto)',
    details: srcs.length ? `pacote: ${srcs.map(s => s.rel).join(', ')}` : 'arquivos do projeto',
  };
}

// ---------- traduções gettext (.po) do próprio jogo ----------
// Se o jogo já tem idiomas em .po (com o texto em inglês como chave), a tradução vai para o
// .po do inglês: o jogo continua em "English" e mostra o português, com todos os diálogos.
function listedTranslations(read) {
  const b = read('project.binary') || read('project.godot');
  if (!b) return null;
  const s = b.toString('latin1');
  const out = new Set();
  for (const m of s.matchAll(/res:\/\/([\x20-\x7e]+?\.(?:po|translation))/g)) out.add(m[1]);
  return out;
}

function poPlan(files, read) {
  const listed = listedTranslations(read);
  let pos = files.filter(f => /\.po$/i.test(f.path) && !/(^|\/)addons\//.test(f.path));
  if (listed && listed.size) pos = pos.filter(f => listed.has(f.path));
  if (!pos.length) return null;
  const parsed = [];
  for (const f of pos) {
    try { const p = po.parsePo(read(f.path).toString('utf8')); parsed.push({ f, p, lang: po.language(p) }); } catch { /* ignora */ }
  }
  const en = parsed.find(x => /^en([_-](US|GB))?$/i.test(x.lang || '')) || parsed.find(x => /(^|\/)en([_-](US|GB))?\.po$/i.test(x.f.path));
  if (!en) return null;
  const union = new Map();
  for (const x of [en, ...parsed.filter(y => y !== en)]) for (const e of x.p.entries) if (e.id && !union.has(po.keyOf(e))) union.set(po.keyOf(e), e);
  const enMap = new Map(en.p.entries.filter(e => e.id).map(e => [po.keyOf(e), e]));
  const items = [...union.entries()].map(([k, e]) => {
    const ee = enMap.get(k);
    const display = (ee && ee.str) || e.id;
    return { key: k, e, display, plural: e.plural };
  });
  const covered = new Set();
  items.forEach(i => { covered.add(i.display); covered.add(i.e.id); });
  return { en, items, covered, listed };
}

function buildEnPo(plan, onText) {
  const out = { entries: plan.en.p.entries.map(e => ({ ...e })) };
  const idx = new Map(out.entries.filter(e => e.id).map((e, i) => [po.keyOf(e), e]));
  let changed = false;
  for (const it of plan.items) {
    const t = isText(it.display) ? onText({ text: it.display, where: plan.en.f.path, group: 'Textos do jogo', po: true }) : undefined;
    let e = idx.get(it.key);
    if (!e) {
      if (t === undefined) continue;
      e = { comments: [], ctx: it.e.ctx, id: it.e.id, plural: it.e.plural, str: '', strs: it.e.plural ? ['', ''] : null };
      out.entries.push(e); idx.set(it.key, e);
    }
    if (t === undefined) continue;
    if (e.plural !== null) e.strs = (e.strs && e.strs.length ? e.strs : ['', '']).map(() => t);
    else e.str = t;
    changed = true;
  }
  return changed ? Buffer.from(po.buildPo(out), 'utf8') : null;
}

function walk(ctx, onText, sink, warnings) {
  const stats = { files: 0, gdc: 0, rscc: 0, po: null };
  const pckErrors = [];
  const srcs = pckSources(ctx, pckErrors);
  pckErrors.forEach(e => warnings.push(e));
  // fonte única: arquivos do .pck e/ou soltos
  const files = [];
  for (const { rel, pck } of srcs) {
    for (const e of pck.entries) {
      if (e.flags & 3) continue;
      files.push({ path: e.path, src: rel, pck, entry: e });
    }
  }
  const loose = looseFiles(ctx);
  for (const rel of loose) files.push({ path: rel, src: null, file: rel });
  if (ctx.exists('project.godot')) files.push({ path: 'project.godot', src: null, file: 'project.godot' });
  const byPath = new Map(files.map(f => [f.path, f]));
  const cache = new Map();
  const read = (p) => {
    const f = byPath.get(p);
    if (!f) return null;
    if (cache.has(p)) return cache.get(p);
    let b = null;
    try { b = f.pck ? f.pck.read(f.entry) : ctx.readFile(f.file); } catch { b = null; }
    if (b && b.length < 4 * 1024 * 1024) cache.set(p, b);
    return b;
  };
  const repl = new Map(); // pck rel -> Map(index, buf)
  const emit = (f, out) => {
    if (f.pck) { if (!repl.has(f.src)) repl.set(f.src, { pck: f.pck, m: new Map() }); repl.get(f.src).m.set(f.entry.index, out); }
    else if (sink) sink.file(f.file, out);
  };
  try {
    const plan = poPlan(files, read);
    let onOther = onText;
    if (plan) {
      stats.po = plan.en.f.path;
      const out = buildEnPo(plan, onText);
      if (out) emit(plan.en.f, out);
      // textos que já passam pelo .po não são mexidos em cenas/diálogos (o jogo os traduz pelo .po)
      onOther = (u) => (plan.covered.has(u.text) ? undefined : onText(u));
    }
    // caminho original de cada arquivo exportado (pelos .remap), para pular plugins (addons/)
    const original = new Map();
    for (const f of files) {
      if (!/\.remap$/i.test(f.path)) continue;
      const b = read(f.path);
      const m = b && /path="res:\/\/([^"]+)"/.exec(b.toString('utf8'));
      if (m) original.set(m[1], f.path.replace(/\.remap$/i, ''));
    }
    const DIALOG_FILE = /\.(dtl|dialogue)$|\.dialogue-[0-9a-f]+\.(tres|res)$/i;
    for (const f of files) {
      if (!WANT.test(f.path) || /\.po$/i.test(f.path) || skipPath(f.path)) continue;
      const orig = original.get(f.path) || f.path;
      if (orig !== f.path && skipPath(orig)) continue;
      // jogo com idiomas em .po: o resto (cenas, scripts) não é mexido, só diálogos que o .po não cobre
      if (plan && plan.items.length >= 50 && !DIALOG_FILE.test(f.path)) continue;
      if (f.pck && f.entry.size > MAX_FILE) continue;
      // traduções compiladas que o projeto não usa (sobras) ficam de fora
      if (plan && plan.listed && plan.listed.size && /\.translation$/i.test(f.path) && !plan.listed.has(f.path) && !/\.godot\/imported\//.test(f.path)) continue;
      const buf = read(f.path);
      if (!buf || buf.length > MAX_FILE) continue;
      stats.files++;
      try {
        const r = processFile(f.path, buf, onOther, orig);
        if (r.kind === 'gdc') stats.gdc++;
        if (r.out) emit(f, r.out);
      } catch (err) {
        if (/RSCC/.test(err.message)) stats.rscc++;
        else warnings.push(`${f.path}: ${err.message}`);
      }
    }
    if (sink) for (const [rel, { pck, m }] of repl) sink.pck(rel, pck, m);
  } finally { srcs.forEach(s => s.pck.close()); }
  if (stats.gdc && !stats.po) warnings.push(`${stats.gdc} script(s) estão compilados (.gdc); textos escritos direto nesses scripts ainda não são lidos.`);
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
    info: { files: stats.files, po: stats.po, note: stats.po ? `Este jogo tem idiomas próprios (.po): a tradução vai para o idioma Inglês do jogo. Deixe o jogo em English para ver o português.` : 'Textos de cenas, diálogos, traduções do jogo e scripts. Se algo do jogo parar de funcionar, desmarque o grupo "Scripts" e grave de novo.' },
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
