'use strict';
// TyranoBuilder / TyranoScript (data/scenario/*.ks), solto, em app.asar (Electron) ou package.nw (NW.js)
const path = require('path');
const fs = require('../fsx');
const os = require('os');
const AdmZip = require('adm-zip');
const { Asar } = require('../formats/asar');

const TEXT_ATTR_TAGS = /^(glink|ptext|mtext|button|chara_new|chara_ptext|link|dialog|tb_ptext_show|tb_show_message_window)$/i;
const ATTRS = ['text', 'jname', 'name_text', 'hint', 'label_ok', 'label_cancel'];
const SCENARIO = /^(.*\/)?data\/scenario\/.+\.ks$/i;
// fs comum de propósito: este arquivo é do app e, instalado, fica dentro do app.asar dele
const FIT_SCRIPT = require('fs').readFileSync(path.join(__dirname, 'tyrano_fit.js'), 'utf8');

// ---------- containers ----------
// Cada um: { files, index, read(caminho), write(Map caminho -> Buffer) }
function container(names, read, write) {
  const files = names.filter(f => SCENARIO.test(f));
  if (!files.length) return null;
  const index = `${SCENARIO.exec(files[0])[1] || ''}index.html`;
  return { files, index: names.includes(index) ? index : null, read, write };
}

function containers(ctx) {
  const list = [];
  for (const root of ['', 'resources/app/', 'www/', 'package.nw/']) {
    const names = ctx.list(`${root}data/scenario`, { recursive: true }).map(f => `${root}data/scenario/${f}`);
    if (!names.length) continue;
    if (ctx.exists(`${root}index.html`)) names.push(`${root}index.html`);
    list.push(container(names, f => ctx.readFile(f), (changes) => { for (const [f, data] of changes) ctx.writeFile(f, data); }));
  }
  const rel = 'resources/app.asar';
  if (ctx.exists(rel)) {
    try {
      const asar = new Asar(ctx.originalPath(rel));
      const loose = (f) => `${rel}.unpacked/${f}`;
      list.push(container(asar.list(), f => (asar.isUnpacked(f) ? ctx.readFile(loose(f)) : asar.read(f)), (changes) => {
        const packed = new Map();
        for (const [f, data] of changes) { if (asar.isUnpacked(f)) ctx.writeFile(loose(f), data); else packed.set(f, data); }
        if (!packed.size) return;
        const tmp = path.join(os.tmpdir(), `nto_${process.pid}_${Date.now()}.tmp`);
        try { asar.writeTo(tmp, packed); ctx.copyIn(tmp, rel); } finally { fs.rmSync(tmp, { force: true }); }
      }));
    } catch { /* não é asar válido */ }
  }
  if (ctx.exists('package.nw') && fs.statSync(ctx.originalPath('package.nw')).isFile()) {
    try {
      const zip = new AdmZip(ctx.originalPath('package.nw'));
      list.push(container(zip.getEntries().map(e => e.entryName), f => zip.getEntry(f).getData(), (changes) => {
        for (const [f, data] of changes) zip.updateFile(zip.getEntry(f), data);
        ctx.writeFile('package.nw', zip.toBuffer());
      }));
    } catch { /* não é zip */ }
  }
  return list.filter(Boolean);
}

function detect(ctx) {
  const c = containers(ctx);
  if (!c.length) return null;
  return { score: 90, label: 'TyranoBuilder / TyranoScript', details: `${c.reduce((a, x) => a + x.files.length, 0)} cenários (.ks)` };
}

// ---------- parser ----------
// visitor(text, group) -> nova string ou undefined
// charas: personagens do jogo (nome interno e nome mostrado -> nome interno), ver findCharas
function processKs(src, visitor, charas = new Map()) {
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.split(/\r?\n/);
  let block = null; // 'script' | 'html' | 'comment'
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    if (block === 'comment') { if (t.includes('*/')) block = null; continue; }
    if (block === 'script') { if (/^\[endscript\]|^@endscript/i.test(t)) block = null; continue; }
    if (block === 'html') { if (/^\[endhtml\]|^@endhtml/i.test(t)) block = null; continue; }
    if (!t || t.startsWith(';') || t.startsWith('*')) continue;
    if (t.startsWith('/*')) { if (!t.includes('*/')) block = 'comment'; continue; }
    if (/^(\[iscript\]|@iscript)/i.test(t)) { block = 'script'; continue; }
    if (/^(\[html\b|@html)/i.test(t)) { block = 'html'; continue; }
    const lead = raw.slice(0, raw.length - raw.trimStart().length);
    if (t.startsWith('#')) {
      const m = /^#([^:]+)(:.*)?$/.exec(t);
      if (m && /\p{L}/u.test(m[1])) {
        const name = m[1].trim();
        const r = visitor(name, 'Nomes');
        // Personagem cadastrado: o nome interno liga voz, rosto e animação, então ele fica;
        // o que aparece na tela é o jname do [chara_new], traduzido mais abaixo.
        if (r !== undefined) lines[i] = `${lead}#${charas.has(name) ? charas.get(name) : cleanName(r)}${m[2] || ''}`;
      }
      continue;
    }
    const doTag = (tag, attrs) => {
      if (/^chara_new$/i.test(tag)) return charaNew(attrs, visitor);
      if (SPEAKER_TAGS[tag.toLowerCase()]) return speakerTag(tag, attrs, visitor, charas);
      if (!TEXT_ATTR_TAGS.test(tag)) return attrs;
      // o texto animado ([mtext]) separa palavra por palavra e engole o espaço comum
      const animated = /^mtext$/i.test(tag) || (/^tb_ptext_show$/i.test(tag) && attrOf(attrs, 'anim') === 'true');
      return replaceAttrs(attrs, animated ? (v, g) => visitor(v, g)?.replace(/ /g, '\u00a0') : visitor);
    };
    const doTags = (s) => s.replace(/\[([A-Za-z_]+)((?:"[^"]*"|'[^']*'|[^\]"'])*)\]/g, (whole, tag, attrs) => `[${tag}${doTag(tag, attrs)}]`);
    if (t.startsWith('@')) {
      const m = /^@([A-Za-z_]+)(.*)$/.exec(t);
      if (m) lines[i] = `${lead}@${m[1]}${doTag(m[1], m[2])}`;
      continue;
    }
    let out = t;
    if (/\p{L}/u.test(t.replace(/\[[^\]]*\]/g, ''))) {
      const r = visitor(t, 'Diálogos');
      if (r !== undefined) out = cleanLine(r, t);
    }
    out = doTags(out);
    if (out !== t) lines[i] = lead + out;
  }
  return lines.join(nl);
}

// Tags que apontam para quem fala pelo nome escrito no "#nome"
const SPEAKER_TAGS = { popopo: 'chara', voconfig: 'name', fuki_chara: 'name' };
const RUBY = /\[ruby\b[^\]]*\]/gi;

const cleanName = (s) => s.replace(/[:\s]+/g, ' ').trim();

// A tradução não pode virar comando: "*suspiro*" no começo da linha seria um rótulo, colchete solto seria uma tag.
function cleanLine(r, original) {
  const tags = new Set(original.match(/\[[^\]]*\]/g) || []);
  let s = r.replace(/[\r\n]+/g, ' ').replace(/\[[^\[\]]*\]|[\[\]]/g, m => (tags.has(m) ? m : m.replace(/\[/g, '(').replace(/\]/g, ')')));
  if (/^\s*[*#@;]/.test(s)) s = '_' + s.trimStart(); // "_" no começo: o Tyrano trata a linha como texto comum
  return s;
}

const attrOf = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'\\]]+))`, 'i').exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3]).trim() : '';
};

function findCharas(sources) {
  const map = new Map();
  for (const src of sources) for (const m of src.matchAll(/^(?![ \t]*;).*?[\[@]chara_new\b((?:"[^"]*"|'[^']*'|[^\]"'\r\n])*)/gim)) {
    const name = attrOf(m[1], 'name'), jname = attrOf(m[1], 'jname');
    if (!name) continue;
    map.set(name, name);
    if (jname && !map.has(jname)) map.set(jname, name);
  }
  return map;
}

function charaNew(attrs, visitor) {
  const shown = attrOf(attrs, 'jname');
  if (!/\p{L}/u.test(shown)) return attrs;
  const r = visitor(shown, 'Nomes');
  if (r === undefined) return attrs;
  return attrs.replace(/(\sjname\s*=\s*)("[^"]*"|'[^']*'|[^\s"']+)/i, (_, k) => `${k}"${cleanName(r).replace(/"/g, '”')}"`);
}

function speakerTag(tag, attrs, visitor, charas) {
  const key = SPEAKER_TAGS[tag.toLowerCase()];
  const who = attrOf(attrs, key);
  if (!/\p{L}/u.test(who) || charas.has(who)) return attrs;
  const r = visitor(who, null);
  if (r === undefined) return attrs;
  return attrs.replace(new RegExp(`((?:^|\\s)${key}\\s*=\\s*)("[^"]*"|'[^']*'|[^\\s"']+)`, 'i'), (_, k) => `${k}"${cleanName(r).replace(/"/g, '”')}"`);
}

function replaceAttrs(attrs, visitor) {
  return attrs.replace(/(\b[A-Za-z_]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (whole, name, q, v1, v2) => {
    if (!ATTRS.includes(name.toLowerCase())) return whole;
    const v = v1 !== undefined ? v1 : v2;
    if (!/\p{L}/u.test(v) || /^\s*(&|%[A-Za-z_])/.test(v)) return whole; // &f.variavel e %parametro
    const r = visitor(v, 'Escolhas e botões');
    if (r === undefined) return whole;
    const quote = v1 !== undefined ? '"' : "'";
    return `${name}=${quote}${r.replace(/[\r\n]+/g, ' ').replace(/\[/g, '(').replace(/\]/g, ')').split(quote).join(quote === '"' ? '”' : '’')}${quote}`;
  });
}

const decode = (b) => b.toString('utf8').replace(/^\uFEFF/, '');

// Lê todos os cenários de um pacote e já descobre os personagens cadastrados
function load(c, warnings) {
  const sources = new Map();
  for (const f of c.files) {
    try { sources.set(f, decode(c.read(f))); } catch (e) { warnings.push(`${f}: ${e.message}`); }
  }
  return { sources, charas: findCharas(sources.values()) };
}

async function extract(ctx) {
  const units = new Map();
  const warnings = [];
  for (const c of containers(ctx)) {
    const { sources, charas } = load(c, warnings);
    for (const [f, src] of sources) {
      processKs(src, (key, group) => {
        // o furigana (leitura do kanji) não faz sentido no texto traduzido e corta a frase no meio
        if (group && !units.has(key)) units.set(key, { key, text: key.replace(RUBY, ''), kind: 'tyrano', group, file: f });
        return undefined;
      }, charas);
    }
  }
  return { units: [...units.values()], info: {}, warnings };
}

function addFit(html) {
  const tag = `<script>${FIT_SCRIPT}</script>\n`;
  const at = html.search(/<\/body>/i);
  return at < 0 ? html + tag : html.slice(0, at) + tag + html.slice(at);
}

async function apply(ctx, lookup) {
  let n = 0;
  const warnings = [];
  const visitor = (text, group) => { const t = lookup(text); if (t !== undefined && group) n++; return t; };
  for (const c of containers(ctx)) {
    const { sources, charas } = load(c, warnings);
    const changes = new Map();
    for (const [f, src] of sources) {
      const out = processKs(src, visitor, charas);
      if (out !== src) changes.set(f, Buffer.from(out, 'utf8'));
    }
    if (!changes.size) continue;
    if (c.index) {
      const html = c.read(c.index).toString('utf8');
      if (/tyrano/i.test(html)) changes.set(c.index, Buffer.from(addFit(html), 'utf8'));
    }
    c.write(changes);
  }
  return { translated: n, warnings };
}

module.exports = { id: 'tyrano', name: 'TyranoBuilder', mode: 'files', detect, extract, apply, _internal: { processKs } };
