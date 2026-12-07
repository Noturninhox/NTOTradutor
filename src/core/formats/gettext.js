'use strict';
// Arquivos de tradução gettext (.po), usados por Godot e muitos outros jogos.

function unq(s) {
  return s.replace(/\\(n|t|r|"|\\|a|b|f|v)/g, (m, c) => ({ n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', a: '\x07', b: '\b', f: '\f', v: '\v' })[c]);
}
function q(s) {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n') + '"';
}

// Devolve { entries: [{comments[], ctx, id, plural, str, strs[]}] }
function parsePo(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const entries = [];
  let cur = null, field = null;
  const flush = () => { if (cur && (cur.id !== null)) entries.push(cur); cur = null; field = null; };
  const start = () => { if (!cur) cur = { comments: [], ctx: null, id: null, plural: null, str: null, strs: null }; };
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (line.startsWith('#')) {
      if (cur && cur.id !== null && field && field.startsWith('str')) flush();
      start(); cur.comments.push(raw); continue;
    }
    let m;
    if ((m = /^msgctxt\s+"(.*)"$/.exec(line))) {
      if (cur && cur.id !== null) flush();
      start(); cur.ctx = unq(m[1]); field = 'ctx'; continue;
    }
    if ((m = /^msgid\s+"(.*)"$/.exec(line))) {
      if (cur && cur.id !== null) flush();
      start(); cur.id = unq(m[1]); field = 'id'; continue;
    }
    if ((m = /^msgid_plural\s+"(.*)"$/.exec(line))) { cur.plural = unq(m[1]); field = 'plural'; continue; }
    if ((m = /^msgstr\s+"(.*)"$/.exec(line))) { cur.str = unq(m[1]); field = 'str'; continue; }
    if ((m = /^msgstr\[(\d+)\]\s+"(.*)"$/.exec(line))) { cur.strs = cur.strs || []; cur.strs[+m[1]] = unq(m[2]); field = 'strs' + m[1]; continue; }
    if ((m = /^"(.*)"$/.exec(line)) && cur) {
      const v = unq(m[1]);
      if (field === 'ctx') cur.ctx += v;
      else if (field === 'id') cur.id += v;
      else if (field === 'plural') cur.plural += v;
      else if (field === 'str') cur.str += v;
      else if (field && field.startsWith('strs')) cur.strs[+field.slice(4)] += v;
    }
  }
  flush();
  return { entries };
}

function wrapField(name, value) {
  if (!value.includes('\n') || value === '') return `${name} ${q(value)}`;
  const parts = value.split(/(?<=\n)/);
  return `${name} ""\n` + parts.map(q).join('\n');
}

function buildPo(po) {
  const out = [];
  for (const e of po.entries) {
    const b = [...e.comments];
    if (e.ctx !== null) b.push(wrapField('msgctxt', e.ctx));
    b.push(wrapField('msgid', e.id));
    if (e.plural !== null) {
      b.push(wrapField('msgid_plural', e.plural));
      (e.strs || ['', '']).forEach((s, i) => b.push(wrapField(`msgstr[${i}]`, s || '')));
    } else b.push(wrapField('msgstr', e.str || ''));
    out.push(b.join('\n'));
  }
  return out.join('\n\n') + '\n';
}

const keyOf = (e) => (e.ctx !== null ? e.ctx + '\u0004' : '') + e.id;
function language(po) {
  const h = po.entries.find(e => e.id === '');
  const m = h && /(?:^|\n)Language:\s*([^\n]+)/.exec(h.str || '');
  return m ? m[1].trim() : null;
}

module.exports = { parsePo, buildPo, keyOf, language };
