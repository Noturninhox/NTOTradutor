'use strict';
// Lógica comum do RPG Maker (MV/MZ em JSON e XP/VX/Ace em Ruby Marshal):
// mensagens (401/405) em blocos, escolhas (102/402), nomes de falante e banco de dados.

const DB_FIELDS = new Set(['name', 'nickname', 'profile', 'description', 'message1', 'message2', 'message3', 'message4', 'displayName', 'display_name', 'gameTitle', 'game_title', 'currencyUnit', 'currency_unit']);
const DB_FILES = /^(Actors|Classes|Skills|Items|Weapons|Armors|Enemies|States|System|MapInfos)$/i;
const SYSTEM_ARRAYS = new Set(['elements', 'skillTypes', 'skill_types', 'weaponTypes', 'weapon_types', 'armorTypes', 'armor_types', 'equipTypes', 'etypes', 'basic', 'commands', 'params']);

const visibleLen = (s) => s.replace(/\\[A-Za-z]+\[[^\]]*\]/g, '').replace(/\\[A-Za-z]+<[^>]*>/g, '').replace(/\\[^A-Za-z]/g, '').replace(/\\[A-Za-z]+/g, '').length;

function wrap(text, width, cjk) {
  const out = [];
  for (const para of text.split('\n')) {
    if (cjk && !/\s/.test(para)) {
      let cur = '';
      for (const ch of para) { if (visibleLen(cur + ch) > width && cur) { out.push(cur); cur = ''; } cur += ch; }
      out.push(cur);
      continue;
    }
    let cur = '';
    for (const w of para.split(/ +/)) {
      if (!cur) { cur = w; continue; }
      if (visibleLen(cur + ' ' + w) > width) { out.push(cur); cur = w; } else cur += ' ' + w;
    }
    out.push(cur);
  }
  return out;
}

/**
 * Percorre a estrutura de dados.
 * adapter: { isObj(v), keys(o), get(o,k), set(o,k,v), isCmd(v), code(c), params(c), str(v)->string|null,
 *            mkStr(template, text), cloneCmd(cmd, code, text) }
 * visitor(kind, payload): kind = 'msg' | 'str'
 */
function walk(root, fileBase, A, visitor) {
  const isDb = DB_FILES.test(fileBase);
  const isMap = /^Map\d+$/i.test(fileBase);
  const seen = new Set();

  function handleList(list) {
    let i = 0;
    while (i < list.length) {
      const c = list[i];
      const code = A.code(c);
      if (code === 401 || code === 405) {
        let j = i;
        const lines = [];
        while (j < list.length && A.code(list[j]) === code) { lines.push(A.str(A.params(list[j])[0]) ?? ''); j++; }
        const res = visitor('msg', { lines, code });
        if (res) {
          const indentCmd = list[i];
          const newCmds = res.map(t => A.cloneCmd(indentCmd, code, t));
          list.splice(i, j - i, ...newCmds);
          i += newCmds.length;
        } else i = j;
        continue;
      }
      const p = A.params(c);
      // RPG Maker XP: "Mostrar texto" = 101 com a 1ª linha + 401 com as demais
      if (code === 101 && p && p.length === 1 && A.str(p[0]) != null) {
        let j = i + 1;
        const lines = [A.str(p[0])];
        while (j < list.length && A.code(list[j]) === 401) { lines.push(A.str(A.params(list[j])[0]) ?? ''); j++; }
        const res = visitor('msg', { lines, code: 101 });
        if (res) {
          const newCmds = res.map((t, k) => A.cloneCmd(c, k === 0 ? 101 : 401, t));
          list.splice(i, j - i, ...newCmds);
          i += newCmds.length;
        } else i = j;
        continue;
      }
      if (code === 102 && p && Array.isArray(p[0])) {
        p[0].forEach((s, k) => { const t = A.str(s); if (t != null) { const r = visitor('str', { text: t, group: 'Escolhas' }); if (r != null) p[0][k] = A.mkStr(s, r); } });
      } else if (code === 402 && p && p.length > 1) {
        const t = A.str(p[1]); if (t != null) { const r = visitor('str', { text: t, group: 'Escolhas', silent: true }); if (r != null) p[1] = A.mkStr(p[1], r); }
      } else if (code === 101 && p && p.length > 4) {
        const t = A.str(p[4]); if (t) { const r = visitor('str', { text: t, group: 'Nomes' }); if (r != null) p[4] = A.mkStr(p[4], r); }
      } else if ((code === 320 || code === 324 || code === 325) && p && p.length > 1) {
        const t = A.str(p[1]); if (t) { const r = visitor('str', { text: t, group: 'Nomes' }); if (r != null) p[1] = A.mkStr(p[1], r); }
      }
      i++;
    }
  }

  function visit(v, parentKey, inSystem, depth) {
    if (v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) {
      if (v.length && v.every(x => A.isCmd(x))) { handleList(v); return; }
      const sysArr = inSystem && SYSTEM_ARRAYS.has(parentKey);
      v.forEach((x, k) => {
        if (sysArr) {
          const t = A.str(x);
          if (t) { const r = visitor('str', { text: t, group: 'Banco de dados' }); if (r != null) v[k] = A.mkStr(x, r); return; }
        }
        visit(x, parentKey, inSystem, depth + 1);
      });
      return;
    }
    if (!A.isObj(v)) return;
    const sys = inSystem || /System|Terms|Words/.test(A.className(v) || '') || fileBase === 'System';
    for (const k of A.keys(v)) {
      const val = A.get(v, k);
      const t = A.str(val);
      if (t != null) {
        const okDb = (isDb && fileBase !== 'System' && fileBase !== 'MapInfos' && depth === 1 && DB_FIELDS.has(k)) ||
          (isMap && depth === 0 && (k === 'displayName' || k === 'display_name')) ||
          (sys && (k === 'gameTitle' || k === 'game_title' || k === 'currencyUnit' || k === 'currency_unit' || (A.className(v) || '').includes('Words')));
        if (okDb && t.trim()) {
          const r = visitor('str', { text: t, group: 'Banco de dados' });
          if (r != null) A.set(v, k, A.mkStr(val, r));
        }
        continue;
      }
      if (sys && k === 'messages' && A.isObj(val)) {
        for (const mk of A.keys(val)) {
          const mt = A.str(A.get(val, mk));
          if (mt) { const r = visitor('str', { text: mt, group: 'Banco de dados' }); if (r != null) A.set(val, mk, A.mkStr(A.get(val, mk), r)); }
        }
        continue;
      }
      visit(val, k, sys, depth + 1);
    }
  }
  visit(root, '', false, 0);
}

function makeCollector(units, file) {
  return (kind, p) => {
    if (kind === 'msg') {
      const key = p.lines.join('\n');
      if (!/\p{L}/u.test(key)) return null;
      if (!units.has(key)) {
        const maxLen = Math.max(...p.lines.map(visibleLen));
        units.set(key, { key, text: p.lines.map(s => s.trim()).filter(Boolean).join(' '), kind: 'rpgmaker', group: 'Diálogos', file, width: maxLen, lines: p.lines.length });
      }
      return null;
    }
    if (p.silent || !/\p{L}/u.test(p.text)) return null;
    if (!units.has(p.text)) units.set(p.text, { key: p.text, text: p.text, kind: 'rpgmaker', group: p.group, file });
    return null;
  };
}

function makeApplier(lookup, opts, stats) {
  const cjk = /^(ja|zh)/.test(opts.target || '');
  return (kind, p) => {
    if (kind === 'msg') {
      const key = p.lines.join('\n');
      const t = lookup(key);
      if (t === undefined) return null;
      const orig = Math.max(...p.lines.map(visibleLen));
      const width = opts.wrapWidth > 0 ? opts.wrapWidth : Math.max(orig, cjk ? 20 : 36);
      stats.n++;
      return wrap(t, width, cjk);
    }
    const t = lookup(p.text);
    if (t === undefined) return null;
    if (!p.silent) stats.n++;
    return t;
  };
}

module.exports = { walk, makeCollector, makeApplier, wrap, visibleLen };
