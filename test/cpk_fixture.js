'use strict';
// Monta arquivos CPK (com CRILAYLA e @UTF criptografado) para os testes.
const path = require('path');
const { decryptUtf } = require('../src/core/formats/cpk');

// CRILAYLA: compressor simples (guloso) só para o teste
function compressLayla(data) {
  const head = data.subarray(0, 0x100), D = data.subarray(0x100);
  const bits = [];
  const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  for (let d = D.length - 1; d >= 0;) {
    let best = 0, bestOff = 0;
    for (let off = 0; off < 8192; off++) {
      const s = d + off + 3;
      if (s >= D.length) break;
      let n = 0;
      while (n < 300 && d - n >= 0 && D[s - n] === D[d - n]) n++;
      if (n > best) { best = n; bestOff = off; }
    }
    if (best >= 3) {
      put(1, 1); put(bestOff, 13);
      let rest = best - 3;
      const lv = [2, 3, 5];
      let done = false;
      for (const n of lv) { const max = (1 << n) - 1; const v = Math.min(rest, max); put(v, n); rest -= v; if (v < max) { done = true; break; } }
      if (!done) { while (true) { const v = Math.min(rest, 255); put(v, 8); rest -= v; if (v < 255) break; } }
      d -= best;
    } else { put(0, 1); put(D[d], 8); d--; }
  }
  while (bits.length % 8) bits.push(0);
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) { let v = 0; for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k]; bytes.push(v); }
  const stream = Buffer.from(bytes.reverse());
  const h = Buffer.alloc(16); h.write('CRILAYLA', 'latin1'); h.writeUInt32LE(D.length, 8); h.writeUInt32LE(stream.length, 12);
  return Buffer.concat([h, stream, head]);
}

// @UTF
function utfTable(name, cols, rows, encrypt = false) {
  const strings = ['<NULL>', name];
  const str = (s) => { let i = strings.indexOf(s); if (i < 0) { strings.push(s); i = strings.length - 1; } return i; };
  str(name);
  const TL = { u16: [2, 2], u32: [4, 4], u64: [6, 8], str: [10, 4] };
  const colBuf = [];
  for (const [cname, t] of cols) { const b = Buffer.alloc(5); b[0] = 0x50 | TL[t][0]; b.writeUInt32BE(0, 1); colBuf.push({ b, cname }); }
  const rowSize = cols.reduce((a, [, t]) => a + TL[t][1], 0);
  // pool de strings
  rows.forEach(r => cols.forEach(([c, t]) => { if (t === 'str') str(r[c]); }));
  cols.forEach(([c]) => str(c));
  const offs = []; let pool = [];
  let o = 0;
  for (const s of strings) { offs.push(o); const b = Buffer.from(s + '\0', 'utf8'); pool.push(b); o += b.length; }
  pool = Buffer.concat(pool);
  colBuf.forEach(c => c.b.writeUInt32BE(offs[strings.indexOf(c.cname)], 1));
  const colsB = Buffer.concat(colBuf.map(c => c.b));
  const rowsB = Buffer.alloc(rowSize * rows.length);
  rows.forEach((r, i) => {
    let p = i * rowSize;
    for (const [c, t] of cols) {
      const v = r[c];
      if (t === 'u16') { rowsB.writeUInt16BE(v, p); p += 2; }
      else if (t === 'u32') { rowsB.writeUInt32BE(v, p); p += 4; }
      else if (t === 'u64') { rowsB.writeBigUInt64BE(BigInt(v), p); p += 8; }
      else { rowsB.writeUInt32BE(offs[strings.indexOf(v)], p); p += 4; }
    }
  });
  const rowsOff = 0x20 + colsB.length;
  const strOff = rowsOff + rowsB.length;
  const dataOff = strOff + pool.length;
  const h = Buffer.alloc(0x20);
  h.write('@UTF', 'latin1'); h.writeUInt32BE(dataOff - 8, 4);
  h[8] = 0; h[9] = 1; h.writeUInt16BE(rowsOff - 8, 0x0A); h.writeUInt32BE(strOff - 8, 0x0C); h.writeUInt32BE(dataOff - 8, 0x10);
  h.writeUInt32BE(offs[strings.indexOf(name)], 0x14); h.writeUInt16BE(cols.length, 0x18); h.writeUInt16BE(rowSize, 0x1A); h.writeUInt32BE(rows.length, 0x1C);
  const t = Buffer.concat([h, colsB, rowsB, pool]);
  return encrypt ? decryptUtf(t) : t;
}

function chunk(magic, table) {
  const h = Buffer.alloc(16); h.write(magic, 'latin1'); h.writeUInt32LE(0xFF, 4); h.writeBigUInt64LE(BigInt(table.length), 8);
  return Buffer.concat([h, table]);
}

function makeCpk(files, { encrypt = true } = {}) {
  const align = 0x800;
  const al = (n) => Math.ceil(n / align) * align;
  const tocAt = 0x800;
  const tocCols = [['DirName', 'str'], ['FileName', 'str'], ['FileSize', 'u32'], ['ExtractSize', 'u32'], ['FileOffset', 'u64'], ['ID', 'u32']];
  const mkToc = (rows) => chunk('TOC ', utfTable('CpkTocInfo', tocCols, rows, encrypt));
  let rows = files.map(([p], i) => ({ DirName: path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p), FileName: path.posix.basename(p), FileSize: 0, ExtractSize: 0, FileOffset: 0, ID: i }));
  const tocLen = mkToc(rows).length;
  let cursor = al(tocAt + tocLen);
  const contentAt = cursor;
  const blobs = [];
  files.forEach(([, data, compress], i) => {
    const stored = compress ? compressLayla(data) : data;
    rows[i].FileSize = stored.length; rows[i].ExtractSize = data.length; rows[i].FileOffset = cursor - tocAt;
    blobs.push([cursor, stored]); cursor = al(cursor + stored.length);
  });
  const toc = mkToc(rows);
  const hdrCols = [['ContentOffset', 'u64'], ['ContentSize', 'u64'], ['TocOffset', 'u64'], ['TocSize', 'u64'], ['Align', 'u16'], ['Files', 'u32']];
  const header = chunk('CPK ', utfTable('CpkHeader', hdrCols, [{ ContentOffset: contentAt, ContentSize: cursor - contentAt, TocOffset: tocAt, TocSize: toc.length, Align: align, Files: files.length }], encrypt));
  const out = Buffer.alloc(cursor);
  header.copy(out, 0); out.write('(c)CRI', 0x7FA, 'latin1'); toc.copy(out, tocAt);
  for (const [at, b] of blobs) b.copy(out, at);
  return out;
}

module.exports = { compressLayla, utfTable, makeCpk };
