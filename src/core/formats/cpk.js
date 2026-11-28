'use strict';
// CRI CPK (Persona 3P/4G/5R, NieR, Sonic...). Leitura do índice (TOC), descompressão CRILAYLA
// e gravação por "anexo": os arquivos alterados vão para o fim do CPK e só os campos
// FileOffset/FileSize/ExtractSize da tabela TOC mudam (o resto do pacote fica intacto).
const fs = require('../fsx');

// ---------- @UTF ----------
function decryptUtf(buf) {
  const out = Buffer.from(buf);
  let x = 0x5f;
  for (let i = 0; i < out.length; i++) { out[i] ^= x; x = (x * 0x15) & 0xff; }
  return out;
}
const isEncrypted = (b) => b.readUInt32LE(0) === 0xF5F39E1F;
const TYPE_LEN = [1, 1, 2, 2, 4, 4, 8, 8, 4, 8, 4, 8, 16];

function readValue(b, type, pos, strPool, dataPool) {
  switch (type) {
    case 0: return b[pos];
    case 1: return b.readInt8(pos);
    case 2: return b.readUInt16BE(pos);
    case 3: return b.readInt16BE(pos);
    case 4: return b.readUInt32BE(pos);
    case 5: return b.readInt32BE(pos);
    case 6: return Number(b.readBigUInt64BE(pos));
    case 7: return Number(b.readBigInt64BE(pos));
    case 8: return b.readFloatBE(pos);
    case 9: return b.readDoubleBE(pos);
    case 10: { const o = strPool + b.readUInt32BE(pos); const e = b.indexOf(0, o); return b.toString('utf8', o, e); }
    case 11: { const o = b.readUInt32BE(pos), n = b.readUInt32BE(pos + 4); return b.subarray(dataPool + o, dataPool + o + n); }
    default: return null;
  }
}

// Lê uma tabela @UTF (buffer já decriptado, começando em "@UTF").
// Guarda, para cada célula de linha, a posição em bytes, para poder ser alterada depois.
function parseUtf(b) {
  if (b.toString('latin1', 0, 4) !== '@UTF') throw new Error('Tabela @UTF inválida');
  const rowsOff = b.readUInt16BE(0x0A) + 8;
  const strPool = b.readUInt32BE(0x0C) + 8;
  const dataPool = b.readUInt32BE(0x10) + 8;
  const colCount = b.readUInt16BE(0x18);
  const rowSize = b.readUInt16BE(0x1A);
  const rowCount = b.readUInt32BE(0x1C);
  const cols = [];
  let p = 0x20;
  for (let i = 0; i < colCount; i++) {
    const flags = b[p++];
    const type = flags & 0x0F;
    let name = '';
    if (flags & 0x10) { const o = strPool + b.readUInt32BE(p); name = b.toString('utf8', o, b.indexOf(0, o)); p += 4; }
    let def;
    if (flags & 0x20) { def = readValue(b, type, p, strPool, dataPool); p += TYPE_LEN[type]; }
    cols.push({ name, type, flags, def });
  }
  const rows = [];
  for (let r = 0; r < rowCount; r++) {
    let q = rowsOff + r * rowSize;
    const row = {}, pos = {};
    for (const c of cols) {
      if (c.flags & 0x40) { row[c.name] = readValue(b, c.type, q, strPool, dataPool); pos[c.name] = { at: q, type: c.type }; q += TYPE_LEN[c.type]; }
      else if (c.flags & 0x20) row[c.name] = c.def;
    }
    rows.push({ row, pos });
  }
  return { cols, rows };
}

// ---------- CRILAYLA ----------
function isLayla(b) { return b.length >= 16 && b.toString('latin1', 0, 8) === 'CRILAYLA'; }

function decompressLayla(input) {
  const uncompSize = input.readUInt32LE(8);
  const headerOff = input.readUInt32LE(12);
  const out = Buffer.alloc(uncompSize + 0x100);
  input.copy(out, 0, headerOff + 0x10, headerOff + 0x10 + 0x100);
  let inPos = headerOff + 0x10 - 1;
  const outEnd = 0x100 + uncompSize - 1;
  let pool = 0, left = 0, written = 0;
  const bits = (n) => {
    let v = 0, got = 0;
    while (got < n) {
      if (left === 0) { pool = input[inPos--]; left = 8; }
      const take = Math.min(left, n - got);
      v = (v << take) | ((pool >> (left - take)) & ((1 << take) - 1));
      left -= take; got += take;
    }
    return v;
  };
  const vle = [2, 3, 5, 8];
  while (written < uncompSize) {
    if (bits(1)) {
      let back = outEnd - written + bits(13) + 3;
      let count = 3;
      for (let lvl = 0; ; lvl++) {
        const n = vle[Math.min(lvl, 3)];
        const v = bits(n);
        count += v;
        if (v !== (1 << n) - 1) break;
      }
      for (let i = 0; i < count && written < uncompSize; i++) { out[outEnd - written] = out[back--]; written++; }
    } else {
      out[outEnd - written] = bits(8); written++;
    }
  }
  return out;
}

// ---------- CPK ----------
// overlay: trechos originais (do backup) que substituem o que está no disco ao ler
function readAt(fd, buf, pos, overlay) {
  fs.readSync(fd, buf, 0, buf.length, pos);
  for (const r of overlay || []) {
    const s = Math.max(pos, r.at), e = Math.min(pos + buf.length, r.at + r.bytes.length);
    if (s < e) r.bytes.copy(buf, s - pos, s - r.at, e - r.at);
  }
}

function readChunk(fd, offset, overlay) {
  const head = Buffer.alloc(16);
  readAt(fd, head, offset, overlay);
  const size = Number(head.readBigUInt64LE(8));
  const raw = Buffer.alloc(size);
  readAt(fd, raw, offset + 16, overlay);
  const enc = isEncrypted(raw);
  return { magic: head.toString('latin1', 0, 4), raw, enc, table: enc ? decryptUtf(raw) : raw, offset, size };
}

class CpkFile {
  constructor(file, { overlay = null } = {}) {
    this.file = file;
    this.overlay = overlay;
    this.fd = fs.openSync(file, 'r');
    try { this._read(); } catch (e) { fs.closeSync(this.fd); throw e; }
  }
  close() { try { fs.closeSync(this.fd); } catch { /* ok */ } }
  _read() {
    const magic = Buffer.alloc(4);
    fs.readSync(this.fd, magic, 0, 4, 0);
    if (magic.toString('latin1') !== 'CPK ') throw new Error('Não é um arquivo CPK');
    this.header = readChunk(this.fd, 0, this.overlay);
    this.headerParsed = parseUtf(this.header.table);
    const h = this.headerParsed.rows[0].row;
    this.headerRow = h;
    this.align = h.Align || 0x800;
    if (!h.TocOffset) throw new Error('CPK sem TOC com nomes (só ITOC): não suportado para gravação');
    const tocOffset = h.TocOffset, contentOffset = h.ContentOffset ?? tocOffset;
    this.base = Math.min(tocOffset, contentOffset);
    this.toc = readChunk(this.fd, tocOffset, this.overlay);
    this.tocParsed = parseUtf(this.toc.table);
    this.entries = this.tocParsed.rows.map(({ row, pos }, i) => ({
      index: i,
      path: (row.DirName ? row.DirName + '/' : '') + row.FileName,
      offset: this.base + row.FileOffset,
      size: row.FileSize,
      extractSize: row.ExtractSize ?? row.FileSize,
      pos,
    }));
  }
  read(entry) {
    const b = Buffer.alloc(entry.size);
    fs.readSync(this.fd, b, 0, entry.size, entry.offset);
    if (entry.extractSize !== entry.size && isLayla(b)) return decompressLayla(b);
    return isLayla(b) ? decompressLayla(b) : b;
  }
}

// Devolve o plano de gravação: bytes novos da TOC e os dados a acrescentar no fim do arquivo.
// replacements: Map<entryIndex, Buffer>
function planAppend(cpk, originalSize, replacements) {
  const table = Buffer.from(cpk.toc.table);
  let cursor = Math.ceil(originalSize / cpk.align) * cpk.align;
  const appends = [];
  for (const [idx, data] of replacements) {
    const e = cpk.entries[idx];
    const at = cursor;
    const rel = at - cpk.base;
    const p = e.pos;
    const w = (name, v) => {
      const f = p[name]; if (!f) throw new Error(`Coluna ${name} não é por linha neste CPK`);
      if (f.type === 6 || f.type === 7) table.writeBigUInt64BE(BigInt(v), f.at);
      else if (f.type === 4 || f.type === 5) table.writeUInt32BE(v >>> 0, f.at);
      else throw new Error(`Tipo inesperado na coluna ${name}`);
    };
    w('FileOffset', rel); w('FileSize', data.length);
    if (p.ExtractSize) w('ExtractSize', data.length);
    appends.push({ at, data });
    cursor = Math.ceil((at + data.length) / cpk.align) * cpk.align;
  }
  // completa o fim do arquivo até o alinhamento, como num CPK normal
  if (appends.length) {
    const last = appends[appends.length - 1];
    const pad = cursor - (last.at + last.data.length);
    if (pad > 0) last.data = Buffer.concat([last.data, Buffer.alloc(pad)]);
  }
  const tocBytes = cpk.toc.enc ? decryptUtf(table) : table; // XOR é simétrico
  const regions = [{ at: cpk.toc.offset + 16, bytes: tocBytes }];
  // ContentSize no cabeçalho acompanha o novo tamanho do pacote
  const hp = cpk.headerParsed.rows[0].pos.ContentSize;
  const co = cpk.headerRow.ContentOffset;
  if (hp && co !== undefined && (hp.type === 6 || hp.type === 7)) {
    const ht = Buffer.from(cpk.header.table);
    ht.writeBigUInt64BE(BigInt(cursor - co), hp.at);
    regions.push({ at: 16, bytes: cpk.header.enc ? decryptUtf(ht) : ht });
  }
  return { regions, appends, newSize: cursor };
}

module.exports = { CpkFile, parseUtf, decompressLayla, decryptUtf, planAppend, isLayla };
