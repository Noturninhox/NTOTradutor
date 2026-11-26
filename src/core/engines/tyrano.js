'use strict';
// TyranoBuilder / TyranoScript (data/scenario/*.ks), solto, em app.asar (Electron) ou package.nw (NW.js)
const path = require('path');
const fs = require('../fsx');
const os = require('os');
const AdmZip = require('adm-zip');
const asar = require('@electron/asar');

const TEXT_ATTR_TAGS = /^(glink|ptext|mtext|button|chara_new|chara_ptext|link|dialog|tb_ptext_show|tb_show_message_window)$/i;
const ATTRS = ['text', 'jname', 'name_text'];

// ---------- containers ----------
function containers(ctx) {
  const list = [];
  for (const base of ['data/scenario', 'resources/app/data/scenario', 'www/data/scenario', 'package.nw/data/scenario']) {
    const files = ctx.list(base, { recursive: true }).filter(f => /\.ks$/i.test(f));
    if (files.length) list.push({ type: 'dir', base, files: files.map(f => `${base}/${f}`) });
  }
  if (ctx.exists('resources/app.asar')) {
    try {
      const files = asar.listPackage(ctx.originalPath('resources/app.asar'), { isPack: false })
        .map(f => f.replace(/\\/g, '/').replace(/^\//, '')).filter(f => /^data\/scenario\/.+\.ks$/i.test(f));
      if (files.length) list.push({ type: 'asar', rel: 'resources/app.asar', files });
    } catch { /* não é asar válido */ }
  }
  if (ctx.exists('package.nw') && fs.statSync(ctx.originalPath('package.nw')).isFile()) {
    try {
      const zip = new AdmZip(ctx.originalPath('package.nw'));
      const files = zip.getEntries().map(e => e.entryName).filter(f => /^data\/scenario\/.+\.ks$/i.test(f));
      if (files.length) list.push({ type: 'nw', rel: 'package.nw', files });
    } catch { /* não é zip */ }
  }
  return list;
}

function readKs(ctx, c, f) {
  if (c.type === 'dir') return ctx.readFile(f);
  if (c.type === 'asar') return asar.extractFile(ctx.originalPath(c.rel), f);
  return new AdmZip(ctx.originalPath(c.rel)).getEntry(f).getData();
}

function detect(ctx) {
  const c = containers(ctx);
  if (!c.length) return null;
  return { score: 90, label: 'TyranoBuilder / TyranoScript', details: `${c.reduce((a, x) => a + x.files.length, 0)} cenários (.ks)` };
}

// ---------- parser ----------
// visitor(text, group) -> nova string ou undefined
function processKs(src, visitor) {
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
        const r = visitor(m[1].trim(), 'Nomes');
        if (r !== undefined) lines[i] = `${lead}#${r}${m[2] || ''}`;
      }
      continue;
    }
    const doAttrs = (s) => s.replace(/\[([A-Za-z_]+)([^\]]*)\]/g, (whole, tag, attrs) => {
      if (!TEXT_ATTR_TAGS.test(tag)) return whole;
      return `[${tag}${replaceAttrs(attrs, visitor)}]`;
    });
    if (t.startsWith('@')) {
      const m = /^@([A-Za-z_]+)(.*)$/.exec(t);
      if (m && TEXT_ATTR_TAGS.test(m[1])) lines[i] = `${lead}@${m[1]}${replaceAttrs(m[2], visitor)}`;
      continue;
    }
    const outside = t.replace(/\[[^\]]*\]/g, '');
    if (/\p{L}/u.test(outside)) {
      const r = visitor(t, 'Diálogos');
      if (r !== undefined) lines[i] = lead + r;
    } else {
      const r = doAttrs(t);
      if (r !== t) lines[i] = lead + r;
    }
  }
  return lines.join(nl);
}

function replaceAttrs(attrs, visitor) {
  return attrs.replace(/(\b[A-Za-z_]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (whole, name, q, v1, v2) => {
    if (!ATTRS.includes(name.toLowerCase())) return whole;
    const v = v1 !== undefined ? v1 : v2;
    if (!/\p{L}/u.test(v)) return whole;
    const r = visitor(v, 'Escolhas e botões');
    if (r === undefined) return whole;
    const quote = v1 !== undefined ? '"' : "'";
    return `${name}=${quote}${r.split(quote).join(quote === '"' ? '”' : '’')}${quote}`;
  });
}

const decode = (b) => b.toString('utf8').replace(/^\uFEFF/, '');

async function extract(ctx) {
  const units = new Map();
  const warnings = [];
  for (const c of containers(ctx)) {
    for (const f of c.files) {
      let src;
      try { src = decode(readKs(ctx, c, f)); } catch (e) { warnings.push(`${f}: ${e.message}`); continue; }
      processKs(src, (text, group) => {
        if (!units.has(text)) units.set(text, { key: text, text, kind: 'tyrano', group, file: f });
        return undefined;
      });
    }
  }
  return { units: [...units.values()], info: {}, warnings };
}

async function apply(ctx, lookup) {
  let n = 0;
  const visitor = (text) => { const t = lookup(text); if (t !== undefined) n++; return t; };
  for (const c of containers(ctx)) {
    if (c.type === 'dir') {
      for (const f of c.files) {
        const src = decode(ctx.readFile(f));
        const out = processKs(src, visitor);
        if (out !== src) ctx.writeFile(f, Buffer.from(out, 'utf8'));
      }
    } else if (c.type === 'nw') {
      const zip = new AdmZip(ctx.originalPath(c.rel));
      let changed = false;
      for (const f of c.files) {
        const e = zip.getEntry(f);
        const src = decode(e.getData());
        const out = processKs(src, visitor);
        if (out !== src) { zip.updateFile(e, Buffer.from(out, 'utf8')); changed = true; }
      }
      if (changed) ctx.writeFile(c.rel, zip.toBuffer());
    } else if (c.type === 'asar') {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto_asar_'));
      const orig = ctx.originalPath(c.rel);
      asar.extractAll(orig, tmp);
      // arquivos "unpacked" ficam ao lado do asar e continuam válidos
      let changed = false;
      for (const f of c.files) {
        const p = path.join(tmp, f);
        const src = decode(fs.readFileSync(p));
        const out = processKs(src, visitor);
        if (out !== src) { fs.writeFileSync(p, out, 'utf8'); changed = true; }
      }
      if (changed) {
        const outFile = path.join(os.tmpdir(), `nto_${Date.now()}.asar`);
        await asar.createPackage(tmp, outFile);
        ctx.writeFile(c.rel, fs.readFileSync(outFile));
        fs.unlinkSync(outFile);
        asar.uncacheAll();
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return { translated: n, warnings: [] };
}

module.exports = { id: 'tyrano', name: 'TyranoBuilder', mode: 'files', detect, extract, apply, _internal: { processKs } };
