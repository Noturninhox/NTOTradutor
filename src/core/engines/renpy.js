'use strict';
// Ren'Py: lê os scripts compilados (.rpyc, inclusive dentro de .rpa) e instala um arquivo
// de tradução que troca diálogos, escolhas e textos de interface sem alterar os scripts.
const zlib = require('zlib');
const path = require('path');
const { unpickle, PyObj, PyDict } = require('../formats/pickle');

const OUR_RPY = 'zz_nto_traducao.rpy';
const OUR_JSON = 'nto_traducao.json';

function findGameDir(ctx) {
  for (const cand of ['game', '']) {
    const files = ctx.list(cand, { recursive: false });
    if (files.some(f => /\.(rpyc|rpa|rpy)$/i.test(f))) return cand;
  }
  return null;
}

function detect(ctx) {
  const root = ctx.list('', { recursive: false });
  const gd = findGameDir(ctx);
  if (!gd && !root.some(f => f.startsWith('renpy/'))) return null;
  if (!gd) return null;
  const hasRenpyDir = ctx.list('renpy', { recursive: false }).length > 0;
  return { score: hasRenpyDir ? 100 : 80, details: `Pasta de scripts: ${gd || '(raiz)'}` };
}

// ---------- leitura de .rpa ----------
function readRpa(buf) {
  const header = buf.toString('latin1', 0, Math.min(64, buf.length)).split('\n')[0];
  const parts = header.split(' ');
  let offset, key = 0;
  if (parts[0] === 'RPA-3.0') { offset = parseInt(parts[1], 16); key = parseInt(parts[2], 16) >>> 0; }
  else if (parts[0] === 'RPA-3.2') { offset = parseInt(parts[1], 16); key = parseInt(parts[3], 16) >>> 0; }
  else if (parts[0] === 'RPA-2.0') { offset = parseInt(parts[1], 16); }
  else throw new Error('Formato RPA não suportado: ' + parts[0]);
  const index = unpickle(zlib.inflateSync(buf.subarray(offset)));
  const files = [];
  for (const [name, val] of index.entries) {
    const n = Buffer.isBuffer(name) ? name.toString('utf8') : String(name);
    const first = val[0];
    const off = (Number(first[0]) ^ key) >>> 0;
    const len = (Number(first[1]) ^ key) >>> 0;
    let prefix = first[2] || '';
    prefix = Buffer.isBuffer(prefix) ? prefix : Buffer.from(String(prefix), 'latin1');
    files.push({ name: n, read: () => Buffer.concat([prefix, buf.subarray(off, off + len - prefix.length)]) });
  }
  return files;
}

// ---------- leitura de .rpyc ----------
function readRpyc(buf) {
  if (buf.toString('latin1', 0, 10) === 'RENPY RPC2') {
    let pos = 10;
    for (;;) {
      const slot = buf.readUInt32LE(pos), start = buf.readUInt32LE(pos + 4), len = buf.readUInt32LE(pos + 8);
      pos += 12;
      if (slot === 0) break;
      if (slot === 1) return unpickle(zlib.inflateSync(buf.subarray(start, start + len)));
    }
    throw new Error('rpyc sem bloco de script');
  }
  return unpickle(zlib.inflateSync(buf));
}

const exprStr = (v) => {
  if (typeof v === 'string') return v;
  if (v instanceof PyObj && v.className === 'PyExpr' && typeof v.args[0] === 'string') return v.args[0];
  return null;
};

const LITERAL_RE = /^\s*(?:_p?\(\s*)?[ru]?(["'])((?:\\.|(?!\1).)*)\1\s*\)?\s*$/s;
function literalValue(expr) {
  const m = LITERAL_RE.exec(expr || '');
  if (!m) return null;
  return m[2].replace(/\\n/g, '\n').replace(/\\(["'\\])/g, '$1');
}

function collect(root, say, ui) {
  const seen = new Set();
  const visit = (v, inForeignTl) => {
    if (v === null || typeof v !== 'object' || Buffer.isBuffer(v)) return;
    if (seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) visit(x, inForeignTl); return; }
    if (v instanceof PyDict) { for (const [k, x] of v.entries) { visit(k, inForeignTl); visit(x, inForeignTl); } return; }
    if (!(v instanceof PyObj)) return;
    const cn = v.className;
    const mod = v.cls ? v.cls.module : '';
    let foreign = inForeignTl;
    if (cn === 'Translate' || cn === 'TranslateBlock' || cn === 'TranslateEarlyBlock') {
      const lang = v.attr('language');
      if (lang !== null && lang !== undefined) foreign = true;
    }
    if (!foreign) {
      if ((cn === 'Say' || cn === 'TranslateSay') && mod.startsWith('renpy.ast')) {
        const w = exprStr(v.attr('what'));
        if (w) say.add(w);
      } else if (cn === 'Menu' && mod.startsWith('renpy.ast')) {
        const items = v.attr('items') || [];
        for (const it of items) {
          const label = Array.isArray(it) ? exprStr(it[0]) : null;
          if (label) say.add(label);
        }
      } else if (cn === 'SLDisplayable') {
        const disp = v.attr('displayable');
        const dname = disp && disp.name ? String(disp.name).toLowerCase() : '';
        const positional = v.attr('positional') || [];
        for (const p of positional) {
          const s = exprStr(p);
          if (!s) continue;
          const isMarked = /^\s*_\(/.test(s);
          if (isMarked || /text|label|button/.test(dname)) {
            const val = literalValue(s);
            if (val && /\p{L}/u.test(val) && !/\.(png|jpe?g|webp|ogg|mp3|wav|ttf|otf)$/i.test(val)) ui.add(val);
          }
        }
      }
    }
    if (v.state) visit(v.state, foreign);
    if (v.args) visit(v.args, foreign);
    if (v.items) visit(v.items, foreign);
    if (v.dictitems) visit(v.dictitems, foreign);
  };
  visit(root, false);
}

// .rpy em texto (quando não há .rpyc)
function collectRpy(text, say) {
  const lines = text.split(/\r?\n/);
  let inPython = false, pyIndent = 0;
  for (const raw of lines) {
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (inPython) { if (line && indent <= pyIndent) inPython = false; else continue; }
    if (/^(init\b.*\bpython|python\b.*:|\$)/.test(line)) { if (line.endsWith(':')) { inPython = true; pyIndent = indent; } continue; }
    if (/^(define|default|image|transform|style|screen|label|jump|call|show|hide|scene|play|stop|queue|with|translate|old|new|#)/.test(line)) continue;
    // [quem] "texto"  |  "texto"  |  "escolha":
    const m = /^(?:[A-Za-z_][\w.]*\s+)?(?:@\s*\S+\s+)?"((?:\\.|[^"\\])*)"(?:\s+(?:with\s+\w+|nointeract))?\s*:?\s*$/.exec(line);
    if (m && /\p{L}/u.test(m[1])) say.add(m[1].replace(/\\"/g, '"').replace(/\\n/g, '\n'));
  }
}

async function extract(ctx) {
  const gd = findGameDir(ctx);
  const say = new Set(), ui = new Set();
  const warnings = [];
  const isOurs = (f) => f.endsWith(OUR_RPY) || f.endsWith(OUR_RPY + 'c');
  const inTl = (f) => /(^|\/)tl\//.test(f.slice(gd ? gd.length + 1 : 0));
  const all = ctx.list(gd || '', { recursive: true }).map(f => (gd ? `${gd}/${f}` : f));
  const rpyc = all.filter(f => /\.rpyc$/i.test(f) && !isOurs(f) && !inTl(f));
  const rpyWithoutC = all.filter(f => /\.rpy$/i.test(f) && !isOurs(f) && !inTl(f) && !rpyc.includes(f + 'c'));
  let scripts = 0;
  for (const f of rpyc) {
    try { collect(readRpyc(ctx.readFile(f)), say, ui); scripts++; } catch (e) { warnings.push(`${f}: ${e.message}`); }
  }
  for (const f of all.filter(f => /\.rpa$/i.test(f))) {
    let entries;
    try { entries = readRpa(ctx.readFile(f)); } catch (e) { warnings.push(`${f}: ${e.message}`); continue; }
    const names = new Set(entries.map(e => e.name));
    for (const e of entries) {
      if (/(^|\/)tl\//.test(e.name)) continue;
      if (/\.rpyc$/i.test(e.name)) {
        try { collect(readRpyc(e.read()), say, ui); scripts++; } catch (err) { warnings.push(`${f}:${e.name}: ${err.message}`); }
      } else if (/\.rpy$/i.test(e.name) && !names.has(e.name + 'c')) {
        collectRpy(e.read().toString('utf8'), say); scripts++;
      }
    }
  }
  for (const f of rpyWithoutC) { collectRpy(ctx.readFile(f).toString('utf8'), say); scripts++; }
  for (const s of say) ui.delete(s);
  const units = [
    ...[...say].map(t => ({ key: t, text: t, kind: 'renpy', group: 'Diálogos e escolhas' })),
    ...[...ui].map(t => ({ key: 'ui\u0000' + t, text: t, kind: 'renpy', group: 'Interface' })),
  ];
  if (!scripts) warnings.push('Nenhum script do Ren\'Py foi encontrado.');
  return { units, info: { scripts, gameDir: gd }, warnings };
}

const RPY_TEMPLATE = `# Arquivo criado pelo NTO Tradutor. Apague este arquivo e ${OUR_JSON} (ou use "Restaurar original") para voltar ao texto original.
init 999 python:
    import json as _nto_json

    def _nto_carregar():
        try:
            f = renpy.open_file("${OUR_JSON}")
        except Exception:
            f = renpy.file("${OUR_JSON}")
        try:
            data = f.read()
        finally:
            f.close()
        if isinstance(data, bytes):
            data = data.decode("utf-8")
        return _nto_json.loads(data)

    try:
        _nto_dados = _nto_carregar()
    except Exception:
        _nto_dados = {}
    _nto_falas = _nto_dados.get("say", {})
    _nto_textos = _nto_dados.get("ui", {})

    _nto_filtro_antigo = config.say_menu_text_filter
    def _nto_filtro(s):
        s = _nto_falas.get(s, s)
        if _nto_filtro_antigo is not None:
            s = _nto_filtro_antigo(s)
        return s
    config.say_menu_text_filter = _nto_filtro

    try:
        _nto_replace_antigo = config.replace_text
        def _nto_replace(s):
            s = _nto_textos.get(s, _nto_falas.get(s, s))
            if _nto_replace_antigo is not None:
                s = _nto_replace_antigo(s)
            return s
        config.replace_text = _nto_replace
    except Exception:
        pass
`;

async function apply(ctx, lookup, opts = {}) {
  const ex = opts.extracted || await extract(ctx);
  const gd = ex.info.gameDir;
  const out = { say: {}, ui: {} };
  let n = 0;
  for (const u of ex.units) {
    const t = lookup(u.key);
    if (t === undefined || t === u.text) continue;
    if (u.key.startsWith('ui\u0000')) out.ui[u.text] = t; else out.say[u.text] = t;
    n++;
  }
  const base = gd ? gd + '/' : '';
  ctx.writeFile(path.join(base, OUR_JSON), Buffer.from(JSON.stringify(out), 'utf8'));
  ctx.writeFile(path.join(base, OUR_RPY), Buffer.from(RPY_TEMPLATE.replace(/\n/g, '\r\n'), 'utf8'));
  ctx.trackAdded(path.join(base, OUR_RPY + 'c'));
  return { translated: n, warnings: [] };
}

module.exports = { id: 'renpy', name: "Ren'Py", mode: 'files', detect, extract, apply, _internal: { readRpa, readRpyc, collect } };
