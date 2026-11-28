'use strict';
// Formatos da Ryu Ga Gotoku (Yakuza 0, Kiwami, Kiwami 2, 6...):
//  - PARC (.par): pacote com pastas/arquivos; gravamos por anexo (dados novos no fim + índice alterado)
//  - SLLZ: compressão (padrão LZ e zlib em blocos)
//  - ARMP (.bin): tabelas do banco de dados, onde ficam menus, itens, legendas e falas
// Baseado no ParManager/TF3.YakuzaPlugins (Kaplas) e libARMP (Ret-HZ).
const zlib = require('zlib');
const fs = require('../fsx');

// ---------- SLLZ ----------
function isSllz(b) { return b.length >= 16 && b.toString('latin1', 0, 4) === 'SLLZ'; }

function sllzDecompress(b) {
  const le = b[4] === 0;
  const type = b[5];
  const hsize = le ? b.readUInt16LE(6) : b.readUInt16BE(6);
  const orig = le ? b.readUInt32LE(8) : b.readUInt32BE(8);
  const csize = le ? b.readUInt32LE(12) : b.readUInt32BE(12);
  const input = b.subarray(hsize, csize);
  const out = Buffer.alloc(orig);
  if (type === 1) {
    let ip = 0, op = 0, flag = input[ip++], bits = 8;
    while (op < orig) {
      const copy = (flag & 0x80) !== 0;
      flag = (flag << 1) & 0xFF;
      if (--bits === 0) { flag = input[ip++]; bits = 8; }
      if (copy) {
        const count = (input[ip] & 0xF) + 3;
        const dist = ((input[ip] >> 4) | (input[ip + 1] << 4)) + 1;
        ip += 2;
        for (let i = 0; i < count; i++, op++) out[op] = out[op - dist];
      } else out[op++] = input[ip++];
    }
  } else if (type === 2) {
    let ip = 0, op = 0;
    while (op < orig) {
      let csz = (input[ip] << 16) | (input[ip + 1] << 8) | input[ip + 2];
      const dsz = ((input[ip + 3] << 8) | input[ip + 4]) + 1;
      if ((csz & 0x800000) === 0) {
        const d = zlib.inflateSync(input.subarray(ip + 5, ip + csz));
        d.copy(out, op);
      } else {
        csz &= 0x7FFFFF;
        input.copy(out, op, ip + 5, ip + 5 + dsz);
      }
      ip += csz; op += dsz;
    }
  } else throw new Error('SLLZ: compressão desconhecida ' + type);
  return out;
}

// ---------- PARC ----------
class ParFile {
  constructor(file, { overlay = null } = {}) {
    this.file = file;
    this.fd = fs.openSync(file, 'r');
    this.overlay = overlay;
    try { this._read(); } catch (e) { fs.closeSync(this.fd); throw e; }
  }
  close() { try { fs.closeSync(this.fd); } catch { /* ok */ } }
  _readAt(len, pos) {
    const b = Buffer.alloc(len);
    fs.readSync(this.fd, b, 0, len, pos);
    for (const r of this.overlay || []) {
      const s = Math.max(pos, r.at), e = Math.min(pos + len, r.at + r.bytes.length);
      if (s < e) r.bytes.copy(b, s - pos, s - r.at, e - r.at);
    }
    return b;
  }
  _read() {
    const h = this._readAt(0x20, 0);
    if (h.toString('latin1', 0, 4) !== 'PARC') throw new Error('Não é um arquivo PAR');
    this.le = h[5] === 0;
    const r32 = (b, o) => (this.le ? b.readUInt32LE(o) : b.readUInt32BE(o));
    const folderCount = r32(h, 0x10), folderInfo = r32(h, 0x14), fileCount = r32(h, 0x18), fileInfo = r32(h, 0x1C);
    if (fileCount > 2000000 || folderCount > 2000000) throw new Error('PAR inválido');
    const names = this._readAt((folderCount + fileCount) * 0x40, 0x20);
    const nm = (i) => { const s = names.subarray(i * 0x40, i * 0x40 + 0x40); const z = s.indexOf(0); return s.toString('latin1', 0, z < 0 ? 0x40 : z); };
    const fi = this._readAt(folderCount * 0x20, folderInfo);
    const folders = [];
    for (let i = 0; i < folderCount; i++) {
      const o = i * 0x20;
      folders.push({ name: nm(i), folderCount: r32(fi, o), firstFolder: r32(fi, o + 4), fileCount: r32(fi, o + 8), firstFile: r32(fi, o + 12) });
    }
    this.fileInfoOffset = fileInfo;
    this.fileInfo = this._readAt(fileCount * 0x20, fileInfo);
    this.entries = [];
    const paths = new Array(fileCount);
    const walk = (idx, prefix) => {
      const f = folders[idx];
      const here = idx === 0 ? '' : prefix + (f.name === '.' ? '' : f.name + '/');
      for (let i = f.firstFolder; i < f.firstFolder + f.folderCount; i++) if (i !== idx) walk(i, here);
      for (let i = f.firstFile; i < f.firstFile + f.fileCount; i++) paths[i] = here + nm(folderCount + i);
    };
    if (folders.length) walk(0, '');
    for (let i = 0; i < fileCount; i++) {
      const o = i * 0x20;
      const flag = r32(this.fileInfo, o), size = r32(this.fileInfo, o + 4), csize = r32(this.fileInfo, o + 8);
      const base = r32(this.fileInfo, o + 12), ext = r32(this.fileInfo, o + 20);
      const offset = Number(((BigInt(ext) << 32n) | BigInt(base)) & 0x00FFFFFFFFFFFFFFn);
      this.entries.push({ index: i, path: paths[i] || nm(folderCount + i), compressed: (flag & 0x80000000) !== 0, size, csize, offset });
    }
  }
  read(e) {
    const b = Buffer.alloc(e.csize);
    fs.readSync(this.fd, b, 0, e.csize, e.offset);
    return e.compressed || isSllz(b) ? (isSllz(b) ? sllzDecompress(b) : b) : b;
  }
  head(e, n = 16) {
    const b = Buffer.alloc(Math.min(n, e.csize));
    fs.readSync(this.fd, b, 0, b.length, e.offset);
    return b;
  }
}

// Plano de gravação: dados novos no fim do PAR e índice (tabela de arquivos) apontando para eles.
function parPlanAppend(par, originalSize, replacements, align = 0x800) {
  const info = Buffer.from(par.fileInfo);
  const w32 = (o, v) => (par.le ? info.writeUInt32LE(v >>> 0, o) : info.writeUInt32BE(v >>> 0, o));
  let cursor = Math.ceil(originalSize / align) * align;
  const appends = [];
  for (const [idx, data] of replacements) {
    const o = idx * 0x20;
    const at = cursor;
    w32(o, 0); // sem compressão
    w32(o + 4, data.length); w32(o + 8, data.length);
    w32(o + 12, at % 0x100000000);
    w32(o + 20, Math.floor(at / 0x100000000));
    appends.push({ at, data });
    cursor = Math.ceil((at + data.length) / align) * align;
  }
  if (appends.length) {
    const last = appends[appends.length - 1];
    const pad = cursor - (last.at + last.data.length);
    if (pad > 0) last.data = Buffer.concat([last.data, Buffer.alloc(pad)]);
  }
  return { regions: [{ at: par.fileInfoOffset, bytes: info }], appends, newSize: cursor };
}

// ---------- ARMP ----------
function isArmp(b) { return b.length >= 0x20 && b.toString('latin1', 0, 4) === 'armp'; }

// Devolve as tabelas de texto: [{pos (do array de ponteiros), count, be}]
function armpTextTables(b) {
  const oe = b.readInt32LE(4) === 258;
  const out = [];
  const seen = new Set();
  if (oe) {
    // Old Engine (Yakuza 0, Kiwami): tudo em big-endian, tabela principal em 0x10
    const t = 0x10;
    const ptr = b.readUInt32BE(t + 40), count = b.readInt32BE(t + 44);
    if (count > 0 && ptr > 0 && ptr + count * 4 <= b.length) out.push({ pos: ptr, count, be: true });
    return { oe, tables: out };
  }
  const visit = (t, depth) => {
    if (!t || t + 80 > b.length || seen.has(t) || depth > 6) return;
    seen.add(t);
    const recs = b.readInt32LE(t), fields = b.readInt32LE(t + 4), count = b.readInt32LE(t + 8);
    const ptr = b.readInt32LE(t + 36);
    if (count > 0 && ptr > 0 && ptr + count * 4 <= b.length) out.push({ pos: ptr, count, be: false });
    const indexer = b.readInt32LE(t + 60);
    if (indexer > 0) visit(indexer, depth + 1);
    // subtabelas (tipo 0x0D na info de membros)
    const member = b.readInt32LE(t + 72), values = b.readInt32LE(t + 28);
    if (member > 0 && values > 0 && fields > 0 && fields < 100000 && recs >= 0 && recs < 1000000) {
      for (let f = 0; f < fields; f++) {
        if (member + f >= b.length || b[member + f] !== 0x0D) continue;
        const vo = b.readInt32LE(values + f * 4);
        if (vo <= 0) continue;
        for (let r = 0; r < recs; r++) {
          if (vo + r * 8 + 8 > b.length) break;
          const sub = Number(b.readBigInt64LE(vo + r * 8));
          if (sub > 0 && sub < b.length) visit(sub, depth + 1);
        }
      }
    }
  };
  visit(b.readInt32LE(0x10), 0);
  return { oe, tables: out };
}

function armpStrings(b) {
  const { oe, tables } = armpTextTables(b);
  const res = [];
  for (const t of tables) {
    for (let i = 0; i < t.count; i++) {
      const at = t.pos + i * 4;
      const o = t.be ? b.readUInt32BE(at) : b.readUInt32LE(at);
      if (!o || o >= b.length) continue;
      let e = b.indexOf(0, o); if (e < 0) e = b.length;
      res.push({ ptrAt: at, be: t.be, text: b.toString('utf8', o, e) });
    }
  }
  return { oe, strings: res };
}

// map(text) -> novo texto ou undefined. Strings novas vão para o fim do arquivo.
function armpReplace(b, map) {
  const { oe, strings } = armpStrings(b);
  const extra = [];
  let size = b.length;
  size += (16 - (size % 16)) % 16;
  const out = Buffer.from(b);
  const patches = [];
  const cache = new Map();
  for (const s of strings) {
    const nt = map(s.text);
    if (nt === undefined || nt === s.text) continue;
    let at = cache.get(nt);
    if (at === undefined) {
      const bytes = Buffer.from(nt + '\0', 'utf8');
      at = size; size += bytes.length; extra.push(bytes); cache.set(nt, at);
    }
    patches.push([s.ptrAt, at, s.be]);
  }
  if (!patches.length) return null;
  for (const [p, v, be] of patches) be ? out.writeUInt32BE(v, p) : out.writeUInt32LE(v, p);
  const pad = Buffer.alloc((16 - (b.length % 16)) % 16);
  let res = Buffer.concat([out, pad, ...extra]);
  const tail = (16 - (res.length % 16)) % 16;
  if (tail) res = Buffer.concat([res, Buffer.alloc(tail)]);
  // tamanho no cabeçalho (o Old Engine usa; o Dragon Engine costuma deixar 0)
  if (oe) res.writeUInt32BE(res.length, 0x0C);
  else if (res.readUInt32LE(0x0C) !== 0) res.writeUInt32LE(res.length, 0x0C);
  return res;
}

module.exports = { isSllz, sllzDecompress, ParFile, parPlanAppend, isArmp, armpTextTables, armpStrings, armpReplace };
