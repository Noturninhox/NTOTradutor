'use strict';
// Godot Engine 3.x e 4.x:
//  - PCK (pacote do jogo, separado ou embutido no .exe): leitura e gravação por anexo
//  - recursos binários (.scn/.res, "RSRC"): textos de cenas e recursos, regravados com os
//    deslocamentos internos corrigidos
//  - recursos em texto (.tscn/.tres), scripts .gd, Dialogic (.dtl), Dialogue Manager (.dialogue),
//    JSON (inclui Ink) e traduções compiladas (Translation / OptimizedTranslation / PHashTranslation)
// Formatos conforme o código-fonte do Godot (core/io/file_access_pack.cpp, resource_format_binary.cpp,
// scene/resources/packed_scene.cpp, core/string/optimized_translation.cpp).
const crypto = require('crypto');
const fs = require('../fsx');
const SMAZ = require('./smaz_codebook.json');

// ======================= PCK =======================
const GDPC = 0x43504447;

function peSectionOffset(fd, size) {
  const b = Buffer.alloc(0x400);
  fs.readSync(fd, b, 0, Math.min(0x400, size), 0);
  if (b.toString('latin1', 0, 2) !== 'MZ') return 0;
  const pe = b.readUInt32LE(0x3C);
  if (pe + 24 > b.length || b.toString('latin1', pe, pe + 4) !== 'PE\0\0') return 0;
  const nsec = b.readUInt16LE(pe + 6), optSize = b.readUInt16LE(pe + 20);
  const tbl = pe + 24 + optSize;
  const secs = Buffer.alloc(nsec * 40);
  fs.readSync(fd, secs, 0, secs.length, tbl);
  for (let i = 0; i < nsec; i++) {
    const name = secs.toString('latin1', i * 40, i * 40 + 8).replace(/\0+$/, '');
    if (name === 'pck') return secs.readUInt32LE(i * 40 + 20);
  }
  return 0;
}

class PckFile {
  constructor(file, { overlay = null, size = null } = {}) {
    this.file = file;
    this.fd = fs.openSync(file, 'r');
    this.overlay = overlay;
    try { this.size = size ?? fs.fstatSync(this.fd).size; this._read(); } catch (e) { fs.closeSync(this.fd); throw e; }
  }
  close() { try { fs.closeSync(this.fd); } catch { /* ok */ } }
  _at(len, pos) {
    const b = Buffer.alloc(len);
    fs.readSync(this.fd, b, 0, len, pos);
    for (const r of this.overlay || []) {
      const s = Math.max(pos, r.at), e = Math.min(pos + len, r.at + r.bytes.length);
      if (s < e) r.bytes.copy(b, s - pos, s - r.at, e - r.at);
    }
    return b;
  }
  _locate() {
    if (this._at(4, 0).readUInt32LE(0) === GDPC) return { start: 0, mode: 'file' };
    const sec = peSectionOffset(this.fd, this.size);
    if (sec) for (let i = 0; i < 8; i++) if (this._at(4, sec + i).readUInt32LE(0) === GDPC) return { start: sec + i, mode: 'section' };
    if (this.size > 16) {
      const t = this._at(12, this.size - 12);
      if (t.readUInt32LE(8) === GDPC) {
        const ds = Number(t.readBigUInt64LE(0));
        const start = this.size - 12 - ds;
        if (start >= 0 && this._at(4, start).readUInt32LE(0) === GDPC) return { start, mode: 'trailer' };
      }
    }
    return null;
  }
  _read() {
    const loc = this._locate();
    if (!loc) throw new Error('Pacote Godot (.pck) não encontrado');
    this.start = loc.start; this.mode = loc.mode;
    const h = this._at(0x80, this.start);
    this.version = h.readUInt32LE(4);
    this.godot = `${h.readUInt32LE(8)}.${h.readUInt32LE(12)}.${h.readUInt32LE(16)}`;
    let p = 20, flags = 0, fileBase = 0, dirAt;
    if (this.version === 1 || this.version === 0) {
      p += 64; dirAt = this.start + p;
    } else if (this.version === 2) {
      flags = h.readUInt32LE(p); p += 4;
      fileBase = Number(h.readBigUInt64LE(p)); p += 8;
      p += 64; dirAt = this.start + p;
    } else if (this.version === 3 || this.version === 4) {
      flags = h.readUInt32LE(p); p += 4;
      fileBase = Number(h.readBigUInt64LE(p)); p += 8;
      dirAt = this.start + Number(h.readBigUInt64LE(p));
    } else throw new Error('Versão de .pck não suportada: ' + this.version);
    if (flags & 1) throw new Error('O .pck deste jogo é criptografado (não suportado)');
    if (this.version >= 3 && dirAt >= this.size) throw new Error('O .pck está incompleto ou danificado (o índice fica além do fim do arquivo). Na Steam: botão direito no jogo > Propriedades > Arquivos instalados > Verificar integridade.');
    if (flags & 4) throw new Error('Pacote .pck "sparse" (arquivos separados) ainda não é suportado');
    this.flags = flags;
    const relBase = this.version >= 3 || (this.version === 2 && (flags & 2));
    const count = this._at(4, dirAt).readUInt32LE(0);
    if (count > 2000000) throw new Error('.pck inválido');
    // lê o diretório em blocos
    const dirLen = Math.min(this.size - dirAt, Math.max(4096, count * 400));
    const d = this._at(dirLen, dirAt);
    let q = 4;
    const raw = [];
    for (let i = 0; i < count; i++) {
      const sl = d.readUInt32LE(q); q += 4;
      const path = d.toString('utf8', q, q + sl).replace(/\0+$/, ''); q += sl;
      const entryPos = dirAt + q;
      const ofs = Number(d.readBigUInt64LE(q)), size = Number(d.readBigUInt64LE(q + 8));
      const md5 = d.subarray(q + 16, q + 32);
      q += 32;
      let fflags = 0;
      if (this.version >= 2) { fflags = d.readUInt32LE(q); q += 4; }
      raw.push({ index: i, path: path.replace(/^res:\/\//, ''), ofs, size, md5: Buffer.from(md5), flags: fflags, entryPos });
    }
    // base dos deslocamentos: tenta as possibilidades e fica com a que lê arquivos válidos
    const bases = [...new Set(relBase ? [this.start + fileBase, fileBase] : [fileBase, this.start + fileBase, this.start])];
    this.base = bases[0];
    if (bases.length > 1) {
      let best = -1;
      for (const b of bases) {
        let ok = 0;
        for (const e of raw.slice(0, 24)) {
          if (e.flags & 3 || e.size < 4) continue;
          const at = b + e.ofs;
          if (at + 4 > this.size) continue;
          const m = this._at(4, at).toString('latin1');
          if (/^(RSRC|RSCC|GDSC|\[gd_|\[rem|\[dep|\[pre|exte|\{|var |GST2|RIFF|OggS|\x89PNG|func|class|@too|##|#)/.test(m) || /^[\x09\x0A\x0D\x20-\x7E]{4}$/.test(m)) ok++;
        }
        if (ok > best) { best = ok; this.base = b; }
      }
    }
    this.entries = raw.map(e => ({ ...e, offset: this.base + e.ofs }));
  }
  read(e) { return this._at(e.size, e.offset); }
}

// Plano: dados novos no fim do arquivo + entradas do diretório apontando para eles.
function pckPlanAppend(pck, originalSize, replacements) {
  let cursor = Math.ceil(originalSize / 16) * 16;
  const regions = [], appends = [];
  for (const [idx, data] of replacements) {
    const e = pck.entries[idx];
    const at = cursor;
    const r = Buffer.alloc(32);
    r.writeBigUInt64LE(BigInt(at - pck.base), 0);
    r.writeBigUInt64LE(BigInt(data.length), 8);
    crypto.createHash('md5').update(data).digest().copy(r, 16);
    regions.push({ at: e.entryPos, bytes: r });
    appends.push({ at, data });
    cursor = at + data.length;
    const pad = (16 - (cursor % 16)) % 16;
    if (pad) { appends[appends.length - 1].data = Buffer.concat([data, Buffer.alloc(pad)]); cursor += pad; }
  }
  if (pck.mode === 'trailer' && appends.length) {
    const t = Buffer.alloc(12);
    t.writeBigUInt64LE(BigInt(cursor + 12 - 12 - pck.start), 0);
    t.writeUInt32LE(GDPC, 8);
    appends.push({ at: cursor, data: t });
    cursor += 12;
  }
  return { regions, appends, newSize: cursor };
}

// ======================= recursos binários (RSRC) =======================
const TEXT_KEY = /^(text|texts|bbcode_text|tooltip_text|hint_tooltip|placeholder_text|title|dialog_text|dialog_title|window_title|ok_button_text|cancel_button_text|description|caption|message|messages|dialogue|dialog|dialogs|line|lines|speaker|choices|choice|options|responses|response|prompt|subtitle|subtitles|display_name|question|answer|answers|hint|tip|tips|label|body|content|quote|entries|pages|page)$|_(text|texts|title|label|message|messages|description|desc|dialog|dialogue|dialogues|lines|line|caption|prompt|choices|options|subtitle|subtitles|name|names|question|answer|hint|tip|tips|body|content)$/i;

class Rd {
  constructor(b) { this.b = b; this.p = 0; this.be = false; this.real64 = false; }
  u8() { return this.b[this.p++]; }
  u16() { const v = this.be ? this.b.readUInt16BE(this.p) : this.b.readUInt16LE(this.p); this.p += 2; return v; }
  u32() { const v = this.be ? this.b.readUInt32BE(this.p) : this.b.readUInt32LE(this.p); this.p += 4; return v; }
  i32() { const v = this.be ? this.b.readInt32BE(this.p) : this.b.readInt32LE(this.p); this.p += 4; return v; }
  u64() { const v = this.be ? this.b.readBigUInt64BE(this.p) : this.b.readBigUInt64LE(this.p); this.p += 8; return Number(v); }
  skip(n) { this.p += n; if (this.p > this.b.length) throw new Error('fim inesperado'); }
  ustr() {
    const at = this.p;
    const len = this.u32();
    if (len > this.b.length - this.p) throw new Error('string inválida');
    const s = this.b.toString('utf8', this.p, this.p + len).replace(/\0+$/, '');
    this.p += len;
    return { t: 's', at, total: 4 + len, v: s };
  }
  real(n) { this.skip(n * (this.real64 ? 8 : 4)); }
}

function rdVariant(r, ctx) {
  const t = r.u32();
  switch (t) {
    case 1: return { t: 'x' };
    case 2: case 3: case 23: r.skip(4); return { t: 'n', v: null };
    case 40: case 41: r.skip(8); return { t: 'x' };
    case 4: r.real(1); return { t: 'x' };
    case 5: case 44: return r.ustr();
    case 10: r.real(2); return { t: 'x' };
    case 45: r.skip(8); return { t: 'x' };
    case 11: r.real(4); return { t: 'x' };
    case 46: r.skip(16); return { t: 'x' };
    case 12: r.real(3); return { t: 'x' };
    case 47: r.skip(12); return { t: 'x' };
    case 50: case 13: case 14: r.real(4); return { t: 'x' };
    case 51: r.skip(16); return { t: 'x' };
    case 15: r.real(6); return { t: 'x' };
    case 18: r.real(6); return { t: 'x' };
    case 16: r.real(9); return { t: 'x' };
    case 17: r.real(12); return { t: 'x' };
    case 52: r.real(16); return { t: 'x' };
    case 20: r.skip(ctx.major >= 4 ? 16 : (r.real64 ? 32 : 16)); return { t: 'x' };
    case 22: {
      const nc = r.u16(); let sc = r.u16() & 0x7FFF;
      if (ctx.fmt < 3) sc += 1;
      for (let i = 0; i < nc + sc; i++) { const id = r.u32(); if (id & 0x80000000) r.skip(id & 0x7FFFFFFF); }
      return { t: 'x' };
    }
    case 24: {
      const ot = r.u32();
      if (ot === 1) { r.ustr(); r.ustr(); } else if (ot === 2 || ot === 3) r.skip(4);
      return { t: 'x' };
    }
    case 25: case 42: case 43: return { t: 'x' };
    case 26: {
      const n = r.u32() & 0x7FFFFFFF;
      const entries = [];
      for (let i = 0; i < n; i++) entries.push([rdVariant(r, ctx), rdVariant(r, ctx)]);
      return { t: 'd', entries };
    }
    case 30: {
      const n = r.u32() & 0x7FFFFFFF;
      const items = [];
      for (let i = 0; i < n; i++) items.push(rdVariant(r, ctx));
      return { t: 'a', items };
    }
    case 31: { const n = r.u32(); const at = r.p; r.skip(n); r.skip((4 - (n % 4)) % 4); return { t: 'bytes', at, n }; }
    case 32: { const n = r.u32(); const at = r.p; r.skip(n * 4); return { t: 'i32', at, n }; }
    case 33: { const n = r.u32(); r.skip(n * (ctx.major >= 4 ? 4 : (r.real64 ? 8 : 4))); return { t: 'x' }; }
    case 48: case 49: { const n = r.u32(); r.skip(n * 8); return { t: 'x' }; }
    case 34: { const n = r.u32(); const items = []; for (let i = 0; i < n; i++) items.push(r.ustr()); return { t: 'a', items }; }
    case 35: { const n = r.u32(); r.real(n * 3); return { t: 'x' }; }
    case 37: { const n = r.u32(); r.real(n * 2); return { t: 'x' }; }
    case 36: { const n = r.u32(); r.skip(n * 16); return { t: 'x' }; }
    case 53: { const n = r.u32(); r.real(n * 4); return { t: 'x' }; }
    default: throw new Error('tipo de valor desconhecido ' + t);
  }
}

function parseRsrc(b, shift = 0) {
  if (b.toString('latin1', 0, 4) !== 'RSRC') throw new Error(b.toString('latin1', 0, 4) === 'RSCC' ? 'recurso comprimido (RSCC) não suportado' : 'não é RSRC');
  const r = new Rd(b);
  r.p = 4;
  r.be = r.u32() !== 0;
  const real64 = r.u32() !== 0;
  const major = r.u32(); r.u32();
  const fmt = r.u32();
  const ctx = { major, fmt };
  const type = r.ustr().v;
  const importAt = r.p; r.u64();
  let usesUid = false;
  if (major >= 4) {
    const flags = r.u32();
    usesUid = (flags & 2) !== 0;
    r.real64 = (flags & 4) !== 0;
    r.u64();
    if (flags & 8) r.ustr();
    r.skip(11 * 4);
  } else { r.real64 = real64; r.skip(14 * 4); }
  const nstr = r.u32();
  const strings = [];
  for (let i = 0; i < nstr; i++) strings.push(r.ustr().v);
  const next = r.u32();
  for (let i = 0; i < next; i++) { r.ustr(); r.ustr(); if (usesUid) r.skip(8); }
  const nint = r.u32();
  const internals = [];
  for (let i = 0; i < nint; i++) { const path = r.ustr().v; const at = r.p; internals.push({ path, offAt: at, offset: r.u64() + shift }); }
  const resources = internals.map((ir) => {
    r.p = ir.offset;
    const rtype = r.ustr().v;
    const pc = r.u32();
    const props = [];
    for (let i = 0; i < pc; i++) {
      const id = r.u32();
      let name;
      if (id & 0x80000000) { const len = id & 0x7FFFFFFF; name = b.toString('utf8', r.p, r.p + len).replace(/\0+$/, ''); r.p += len; }
      else name = strings[id];
      props.push({ name, value: rdVariant(r, ctx) });
    }
    return { type: rtype, props };
  });
  return { type, major, fmt, be: r.be, importAt, internals, resources };
}

// Junta strings (nós 's') de um valor, opcionalmente só as de chaves com cara de texto
function collectStrings(v, out, keyOk) {
  if (!v) return;
  if (v.t === 's') { out.push(v); return; }
  if (v.t === 'a') v.items.forEach(x => collectStrings(x, out, keyOk));
  if (v.t === 'd') for (const [k, val] of v.entries) collectStrings(val, out, keyOk);
}
function collectKeyed(v, out, inText) {
  if (!v) return;
  if (v.t === 's') { if (inText) out.push(v); return; }
  if (v.t === 'a') v.items.forEach(x => collectKeyed(x, out, inText));
  if (v.t === 'd') for (const [k, val] of v.entries) collectKeyed(val, out, inText || (k.t === 's' && TEXT_KEY.test(k.v)));
}

function readI32Array(b, node, be) {
  const a = new Array(node.n);
  for (let i = 0; i < node.n; i++) a[i] = be ? b.readInt32BE(node.at + i * 4) : b.readInt32LE(node.at + i * 4);
  return a;
}
function readBytes(b, node) { return b.subarray(node.at, node.at + node.n); }

// Strings traduzíveis de um RSRC: [{node, kind}] (+ info especial para traduções compiladas)
function rsrcTexts(b) {
  const res = parseRsrc(b);
  const found = [];
  const main = res.resources[res.resources.length - 1];
  for (const rs of res.resources) {
    if (rs.type === 'PackedScene') {
      const bundled = rs.props.find(p => p.name === '_bundled');
      if (!bundled || bundled.value.t !== 'd') continue;
      const get = (k) => (bundled.value.entries.find(([kk]) => kk.t === 's' && kk.v === k) || [])[1];
      const names = (get('names') || { items: [] }).items.map(s => s.v);
      const variants = (get('variants') || { items: [] }).items;
      const nodesNode = get('nodes');
      if (!nodesNode || nodesNode.t !== 'i32') continue;
      const nodes = readI32Array(b, nodesNode, res.be);
      const nodeCount = (get('node_count') && 0) || null; void nodeCount;
      // percorre os nós: parent, owner, type, name, instance, nprops, (name, value)*, ngroups, groups*
      let i = 0;
      const used = new Set();
      try {
        while (i < nodes.length) {
          i += 5;
          const np = nodes[i++];
          if (np < 0 || np > 100000) break;
          for (let j = 0; j < np; j++) {
            const nameIdx = nodes[i++] & ((1 << 30) - 1);
            const valIdx = nodes[i++];
            const pname = names[nameIdx];
            if (pname && TEXT_KEY.test(pname) && variants[valIdx] && !used.has(valIdx)) {
              used.add(valIdx);
              const arr = []; collectStrings(variants[valIdx], arr); arr.forEach(n => found.push({ node: n }));
            }
          }
          const ng = nodes[i++];
          if (ng < 0 || ng > 100000) break;
          i += ng;
          // a contagem de nós vem antes em "node_count"; sobrando inteiros (conexões ficam em "conns")
        }
      } catch { /* formato inesperado: fica com o que achou */ }
      // dicionários com chaves de texto dentro das variantes (ex.: dados de diálogo exportados)
      variants.forEach((v, idx) => { if (!used.has(idx)) { const arr = []; collectKeyed(v, arr, false); arr.forEach(n => found.push({ node: n })); } });
      continue;
    }
    if (/^(OptimizedTranslation|PHashTranslation)$/.test(rs.type)) {
      const ht = rs.props.find(p => p.name === 'hash_table'), bt = rs.props.find(p => p.name === 'bucket_table'), st = rs.props.find(p => p.name === 'strings');
      if (ht && bt && st && bt.value.t === 'i32' && st.value.t === 'bytes') found.push({ optimized: { bt: bt.value, st: st.value } });
      continue;
    }
    for (const p of rs.props) {
      if (rs.type === 'Translation' && p.name === 'messages') {
        // Godot 4: dicionário origem -> tradução; Godot 3: [origem, tradução, origem, tradução...]
        if (p.value.t === 'd') p.value.entries.forEach(([, v]) => v.t === 's' && found.push({ node: v }));
        else if (p.value.t === 'a') p.value.items.forEach((v, k) => k % 2 === 1 && v.t === 's' && found.push({ node: v }));
        continue;
      }
      if (/^(script|resource_path|resource_name|resource_local_to_scene)$/.test(p.name)) continue;
      const arr = [];
      if (TEXT_KEY.test(p.name)) collectStrings(p.value, arr); else collectKeyed(p.value, arr, false);
      arr.forEach(n => found.push({ node: n }));
    }
  }
  void main;
  return { res, found };
}

// smaz (descompressão), usado nas traduções compiladas
function smazDecompress(b) {
  let out = '';
  const bytes = [];
  for (let i = 0; i < b.length;) {
    const c = b[i];
    if (c === 254) { bytes.push(b[i + 1]); i += 2; }
    else if (c === 255) { const n = b[i + 1] + 1; for (let k = 0; k < n; k++) bytes.push(b[i + 2 + k]); i += 2 + n; }
    else { for (const ch of SMAZ[c]) bytes.push(ch.charCodeAt(0)); i++; }
  }
  out = Buffer.from(bytes).toString('utf8');
  return out.replace(/\0+$/, '');
}

function optimizedEntries(b, opt, be) {
  const bt = readI32Array(b, opt.bt, be).map(x => x >>> 0);
  const st = readBytes(b, opt.st);
  const elems = [];
  for (let p = 0; p < bt.length;) {
    const size = bt[p], func = bt[p + 1]; void func;
    p += 2;
    for (let i = 0; i < size; i++, p += 4) {
      const off = bt[p + 1], comp = bt[p + 2], unc = bt[p + 3];
      const raw = st.subarray(off, off + comp);
      const text = comp === unc ? raw.toString('utf8').replace(/\0+$/, '') : smazDecompress(raw);
      elems.push({ btIndex: p, text });
    }
  }
  return elems;
}

// Gera um RSRC novo. map(text) -> novo texto | undefined. Devolve null se nada mudou.
function rsrcReplace(b, map) {
  const { res, found } = rsrcTexts(b);
  const reps = [];
  const be = res.be;
  const encStr = (s) => { const u = Buffer.from(s + '\0', 'utf8'); const h = Buffer.alloc(4); be ? h.writeUInt32BE(u.length) : h.writeUInt32LE(u.length); return Buffer.concat([h, u]); };
  const seen = new Set();
  for (const f of found) {
    if (f.node) {
      if (seen.has(f.node.at)) continue;
      seen.add(f.node.at);
      const nt = map(f.node.v);
      if (nt === undefined || nt === f.node.v) continue;
      reps.push({ at: f.node.at, len: f.node.total, bytes: encStr(nt) });
    } else if (f.optimized) {
      const elems = optimizedEntries(b, f.optimized, be);
      const bt = readI32Array(b, f.optimized.bt, be).map(x => x >>> 0);
      const parts = [];
      let off = 0, changed = false;
      const oldSt = readBytes(b, f.optimized.st);
      // recria o bloco de strings sem compressão (o Godot aceita: tamanho comprimido = original)
      for (const e of elems) {
        const nt = map(e.text);
        if (nt !== undefined && nt !== e.text) changed = true;
        const bytes = Buffer.from((nt !== undefined ? nt : e.text) + '\0', 'utf8');
        bt[e.btIndex + 1] = off; bt[e.btIndex + 2] = bytes.length; bt[e.btIndex + 3] = bytes.length;
        parts.push(bytes); off += bytes.length;
      }
      if (!changed) continue;
      void oldSt;
      const nst = Buffer.concat(parts);
      const btBuf = Buffer.alloc(bt.length * 4);
      bt.forEach((v, i) => (be ? btBuf.writeUInt32BE(v, i * 4) : btBuf.writeUInt32LE(v, i * 4)));
      reps.push({ at: f.optimized.bt.at, len: btBuf.length, bytes: btBuf });
      const stLen = Buffer.alloc(4); be ? stLen.writeUInt32BE(nst.length) : stLen.writeUInt32LE(nst.length);
      const pad = Buffer.alloc((4 - (nst.length % 4)) % 4);
      const oldTotal = 4 + f.optimized.n + ((4 - (f.optimized.n % 4)) % 4);
      reps.push({ at: f.optimized.st.at - 4, len: oldTotal, bytes: Buffer.concat([stLen, nst, pad]) });
    }
  }
  if (!reps.length) return null;
  reps.sort((x, y) => x.at - y.at);
  const parts = [];
  let last = 0;
  for (const r of reps) { parts.push(b.subarray(last, r.at), r.bytes); last = r.at + r.len; }
  parts.push(b.subarray(last));
  const out = Buffer.concat(parts);
  const shift = (pos) => { let d = 0; for (const r of reps) if (r.at < pos) d += r.bytes.length - r.len; return pos + d; };
  const w64 = (at, v) => (be ? out.writeBigUInt64BE(BigInt(v), at) : out.writeBigUInt64LE(BigInt(v), at));
  for (const ir of res.internals) w64(ir.offAt, shift(ir.offset));
  const imp = Number(be ? b.readBigUInt64BE(res.importAt) : b.readBigUInt64LE(res.importAt));
  if (imp) w64(res.importAt, shift(imp));
  return out;
}

// ======================= recursos em texto (.tscn / .tres) =======================
function unescapeGd(s) {
  return s.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{6}|.)/g, (m, c) => {
    if (c[0] === 'u' || c[0] === 'U') return String.fromCodePoint(parseInt(c.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\', a: '\x07', b: '\b', f: '\f', v: '\v', 0: '\0' }[c] ?? c;
  });
}
function escapeGd(s, q = '"') {
  return s.replace(/\\/g, '\\\\').replace(q === '"' ? /"/g : /'/g, '\\' + q).replace(/\t/g, '\\t');
}

// Encontra strings: [{start, end, raw, value, key}] em .tscn/.tres
function tresStrings(src) {
  const out = [];
  let prop = null;
  let i = 0, lineStart = true;
  const stack = []; // [{ch, key}] — a chave "herdada" por quem está dentro do contêiner
  let pendingKey = null;
  const inherited = () => (stack.length ? stack[stack.length - 1].key : prop);
  while (i < src.length) {
    const c = src[i];
    if (lineStart) {
      const m = /^[ \t]*([A-Za-z_][\w/:.]*)\s*=\s*/.exec(src.slice(i, i + 300));
      if (m && stack.length === 0) { prop = m[1]; i += m[0].length; lineStart = false; continue; }
      if (src[i] === '[' && stack.length === 0) { prop = null; const e = src.indexOf('\n', i); i = e < 0 ? src.length : e + 1; continue; }
      lineStart = false;
    }
    if (c === '\n') { lineStart = true; i++; continue; }
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; j++; }
      const raw = src.slice(i + 1, j);
      const isKey = /^\s*:/.test(src.slice(j + 1, j + 40)) && stack.length && stack[stack.length - 1].ch === '{';
      if (isKey) pendingKey = unescapeGd(raw);
      else { out.push({ start: i, end: j + 1, value: unescapeGd(raw), key: pendingKey ?? inherited(), dictKey: pendingKey }); pendingKey = null; }
      i = j + 1; continue;
    }
    if (c === '{' || c === '[' || c === '(') { stack.push({ ch: c, key: pendingKey ?? inherited() }); pendingKey = null; }
    else if (c === '}' || c === ']' || c === ')') { stack.pop(); pendingKey = null; }
    else if (c === ',') pendingKey = null;
    i++;
  }
  return out;
}

function tresReplace(src, map, filter) {
  const strs = tresStrings(src).filter(filter);
  let out = '', last = 0, changed = false;
  for (const s of strs) {
    const nt = map(s.value, s);
    if (nt === undefined || nt === s.value) continue;
    out += src.slice(last, s.start) + '"' + escapeGd(nt) + '"';
    last = s.end; changed = true;
  }
  return changed ? out + src.slice(last) : null;
}

// ======================= GDScript (.gd) =======================
function gdStrings(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '#') { const e = src.indexOf('\n', i); i = e < 0 ? src.length : e; continue; }
    if (c === '"' || c === "'") {
      const triple = src.startsWith(c.repeat(3), i);
      const q = triple ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < src.length && !src.startsWith(q, j)) { if (src[j] === '\\') j++; if (!triple && src[j] === '\n') break; j++; }
      const raw = src.slice(i + q.length, j);
      const before = src.slice(Math.max(0, i - 40), i);
      const prefix = /[&^]$/.test(before) ? before.slice(-1) : ''; // &"StringName", ^"NodePath"
      out.push({ start: i, end: j + q.length, q, value: triple ? raw : unescapeGd(raw), before, prefix, triple });
      i = j + q.length; continue;
    }
    i++;
  }
  return out;
}

const GD_CODE_CONTEXT = /(preload|load|get_node|get_node_or_null|has_node|find_node|find_child|connect|disconnect|emit_signal|is_connected|has_signal|has_method|call|call_deferred|callv|get|set|has|is_action_pressed|is_action_just_pressed|is_action_just_released|is_action_released|get_action_strength|get_axis|get_vector|action_press|action_release|play|change_scene|change_scene_to_file|add_to_group|is_in_group|get_nodes_in_group|remove_from_group|set_meta|get_meta|has_meta|get_setting|set_setting|has_setting|load_resource|ResourceLoader\.\w+|OS\.\w+|FileAccess\.\w+|DirAccess\.\w+|JSON\.\w+|tween_property|tween_method|animation_player\.\w+|\.anim\w*|\$|%|match\s*|=\s*=|!\s*=)\s*\(?\s*$/;

function gdReplace(src, map, filter) {
  const strs = gdStrings(src).filter(filter);
  let out = '', last = 0, changed = false;
  for (const s of strs) {
    const nt = map(s.value, s);
    if (nt === undefined || nt === s.value) continue;
    const q = s.triple ? s.q : s.q;
    const body = s.triple ? nt : escapeGd(nt, s.q).replace(/\n/g, '\\n');
    out += src.slice(last, s.start) + q + body + q;
    last = s.end; changed = true;
  }
  return changed ? out + src.slice(last) : null;
}

// ======================= Dialogic 2 (.dtl) e Dialogue Manager (.dialogue) =======================
// Cada linha: [{prefix, text, suffix}] (só "text" é traduzido)
function dialogLines(src, kind) {
  const lines = src.split(/(\r?\n)/);
  const items = [];
  for (let li = 0; li < lines.length; li += 2) {
    const line = lines[li];
    const m0 = /^(\s*)(.*)$/.exec(line);
    const ind = m0[1]; let rest = m0[2];
    if (!rest || /^(#|\/\/)/.test(rest)) continue;
    if (kind === 'dtl') {
      if (/^(\[|label\b|jump\b|return\b|if\b|elif\b|else\b|join\b|leave\b|update\b|set\b|do\b|\{|%|-\s*$)/.test(rest) && !/^- /.test(rest)) continue;
    } else {
      if (/^(~|=>|=><|do\b|set\b|if\b|elif\b|else\b|match\b|when\b|using\b|import\b|while\b|%\s*=>)/.test(rest)) continue;
    }
    let prefix = ind, suffix = '';
    if (/^- /.test(rest)) { // opção de escolha
      prefix += '- '; rest = rest.slice(2);
      const cond = /(\s*(\[(if|else|elif)[^\]]*\]|=>.*|\[#[^\]]*\]).*)$/.exec(rest);
      if (cond) { suffix = cond[1]; rest = rest.slice(0, rest.length - suffix.length); }
    } else {
      const m = /^([^\s:\[\]{}"][^:\[\]{}"]{0,40}?(?:\s*\([^)]*\))?):\s+(.*)$/.exec(rest);
      if (m) { prefix += m[1] + ': '; rest = m[2]; }
      const tag = /(\s*\[#[^\]]*\]\s*)$/.exec(rest);
      if (tag) { suffix = tag[1]; rest = rest.slice(0, rest.length - suffix.length); }
      if (kind === 'dialogue' && /^%\s*/.test(rest)) { const pm = /^%\s*/.exec(rest)[0]; prefix += pm; rest = rest.slice(pm.length); }
    }
    if (!rest.trim()) continue;
    items.push({ li, prefix, text: rest, suffix });
  }
  return { lines, items };
}

function dialogReplace(src, kind, map) {
  const { lines, items } = dialogLines(src, kind);
  let changed = false;
  for (const it of items) {
    const nt = map(it.text, it);
    if (nt === undefined || nt === it.text) continue;
    lines[it.li] = it.prefix + nt.replace(/\n/g, kind === 'dtl' ? '\\\n' : '\\n') + it.suffix;
    changed = true;
  }
  return changed ? lines.join('') : null;
}

// ======================= JSON (inclui Ink) =======================
function jsonReplace(src, map, filter) {
  let data;
  try { data = JSON.parse(src.replace(/^\uFEFF/, '')); } catch { return { strings: [], out: null }; }
  const strings = [];
  let changed = false;
  const walk = (v, key) => {
    if (typeof v === 'string') {
      const ink = v.startsWith('^');
      const text = ink ? v.slice(1) : v;
      const s = { value: text, key, ink };
      if (filter(s)) {
        strings.push(s);
        const nt = map(text, s);
        if (nt !== undefined && nt !== text) { changed = true; return ink ? '^' + nt : nt; }
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(x => walk(x, key));
    if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = walk(x, k); return o; }
    return v;
  };
  const nd = walk(data, null);
  if (!changed) return { strings, out: null };
  const indent = /^\s*[{[]\s*\n(\s+)/.exec(src);
  return { strings, out: JSON.stringify(nd, null, indent ? indent[1] : undefined) };
}

module.exports = {
  PckFile, pckPlanAppend, parseRsrc, rsrcTexts, rsrcReplace, smazDecompress, optimizedEntries,
  tresStrings, tresReplace, gdStrings, gdReplace, GD_CODE_CONTEXT, dialogLines, dialogReplace, jsonReplace,
  TEXT_KEY, unescapeGd, escapeGd,
};
