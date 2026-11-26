'use strict';
// Leitor/escritor de arquivos .pak da Unreal Engine (versões 3 a 11).
// Lê entradas sem compressão ou com zlib; grava pacotes de patch sem compressão.
const fs = require('../fsx');
const crypto = require('crypto');
const zlib = require('zlib');

const MAGIC = 0x5A6F12E1;

class Reader {
  constructor(buf, pos = 0) { this.buf = buf; this.pos = pos; }
  u8() { return this.buf[this.pos++]; }
  u32() { const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  i32() { const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v; }
  u64() { const v = Number(this.buf.readBigUInt64LE(this.pos)); this.pos += 8; return v; }
  bytes(n) { const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
  fstring() {
    const len = this.i32();
    if (len === 0) return '';
    if (len > 0) { const s = this.buf.toString('utf8', this.pos, this.pos + len - 1); this.pos += len; return s; }
    const n = -len; const s = this.buf.toString('utf16le', this.pos, this.pos + (n - 1) * 2); this.pos += n * 2; return s;
  }
}

function fstringBuf(s) {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(s)) { const b = Buffer.alloc(4 + s.length + 1); b.writeInt32LE(s.length + 1); b.write(s, 4, 'latin1'); return b; }
  const b = Buffer.alloc(4 + (s.length + 1) * 2); b.writeInt32LE(-(s.length + 1)); b.write(s, 4, 'utf16le'); return b;
}

function parseKey(key) {
  if (!key) return null;
  const k = key.trim().replace(/^0x/i, '');
  if (/^[0-9a-f]{64}$/i.test(k)) return Buffer.from(k, 'hex');
  const b = Buffer.from(key.trim(), 'base64');
  if (b.length === 32) return b;
  throw new Error('Chave AES inválida (use 64 caracteres hexadecimais).');
}

function decrypt(buf, key) {
  if (!key) throw new Error('Este .pak é criptografado. Informe a chave AES do jogo nas opções avançadas.');
  const d = crypto.createDecipheriv('aes-256-ecb', key, null);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(buf.subarray(0, buf.length - (buf.length % 16))), d.final()]);
}

function readFooter(fd, size) {
  const tailLen = Math.min(size, 512);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  for (let i = tailLen - 44; i >= 0; i--) {
    if (tail.readUInt32LE(i) !== MAGIC) continue;
    const version = tail.readUInt32LE(i + 4);
    if (version < 1 || version > 12) continue;
    const indexOffset = Number(tail.readBigUInt64LE(i + 8));
    const indexSize = Number(tail.readBigUInt64LE(i + 16));
    if (indexOffset + indexSize > size) continue;
    const after = tailLen - (i + 44);
    const frozen = version === 9 ? 1 : 0;
    const namesBytes = after - frozen;
    const nameCount = version >= 8 ? Math.round(namesBytes / 32) : 0;
    const names = [];
    for (let n = 0; n < nameCount; n++) {
      const raw = tail.subarray(i + 44 + n * 32, i + 44 + (n + 1) * 32);
      const z = raw.indexOf(0);
      names.push(raw.toString('latin1', 0, z < 0 ? 32 : z));
    }
    const indexEncrypted = version >= 4 && i >= 1 ? tail[i - 1] === 1 : false;
    return { version, indexOffset, indexSize, indexEncrypted, names, v8a: version === 8 && nameCount === 4 };
  }
  throw new Error('Arquivo .pak não reconhecido (rodapé não encontrado).');
}

function readLegacyEntry(r, info) {
  const e = { offset: r.u64(), size: r.u64(), usize: r.u64() };
  e.compression = info.v8a ? r.u8() : r.u32();
  if (info.version === 1) r.u64();
  r.bytes(20);
  e.blocks = null;
  if (info.version >= 3) {
    if (e.compression !== 0) {
      const n = r.u32(); e.blocks = [];
      for (let i = 0; i < n; i++) e.blocks.push({ start: r.u64(), end: r.u64() });
    }
    e.encrypted = (r.u8() & 1) === 1;
    e.blockSize = r.u32();
  }
  return e;
}

function headerSize(info, compression, blockCount) {
  let s = 8 + 8 + 8 + (info.v8a ? 1 : 4) + (info.version === 1 ? 8 : 0) + 20;
  if (compression) s += 4 + 16 * blockCount;
  s += info.version >= 3 ? 5 : 0;
  return s;
}

function readEncodedEntry(r, info) {
  const bits = r.u32();
  const comp = (bits >>> 23) & 0x3f;
  const encrypted = (bits & (1 << 22)) !== 0;
  const blockCount = (bits >>> 6) & 0xffff;
  let blockSize = bits & 0x3f;
  blockSize = blockSize === 0x3f ? r.u32() : blockSize << 11;
  const vi = (bit) => ((bits & (1 << bit)) !== 0 ? r.u32() : r.u64());
  const offset = (bits & (1 << 31)) !== 0 ? r.u32() : r.u64();
  const usize = vi(30);
  const size = comp ? vi(29) : usize;
  const base = headerSize(info, comp, blockCount);
  let blocks = null;
  if (blockCount === 1 && !encrypted) blocks = [{ start: base, end: base + size }];
  else if (blockCount > 0) {
    blocks = []; let idx = base;
    for (let i = 0; i < blockCount; i++) {
      let bs = r.u32();
      blocks.push({ start: idx, end: idx + bs });
      if (encrypted) bs = Math.ceil(bs / 16) * 16;
      idx += bs;
    }
  }
  return { offset, size, usize, compression: comp, encrypted, blocks, blockSize };
}

class PakFile {
  constructor(file, aesKey) {
    this.file = file;
    this.key = parseKey(aesKey);
    this.fd = fs.openSync(file, 'r');
    try { this._read(); } catch (e) { fs.closeSync(this.fd); throw e; }
  }
  close() { try { fs.closeSync(this.fd); } catch { /* já fechado */ } }
  _readAt(pos, len) { const b = Buffer.alloc(len); fs.readSync(this.fd, b, 0, len, pos); return b; }
  _readIndexBlob(off, len) {
    let b = this._readAt(off, this.info.indexEncrypted ? Math.ceil(len / 16) * 16 : len);
    if (this.info.indexEncrypted) b = decrypt(b, this.key).subarray(0, len);
    return b;
  }
  _read() {
    const size = fs.fstatSync(this.fd).size;
    const info = this.info = readFooter(this.fd, size);
    const idx = this._readIndexBlob(info.indexOffset, info.indexSize);
    const r = new Reader(idx);
    this.mountPoint = r.fstring();
    const count = r.u32();
    this.entries = new Map();
    if (info.version < 10) {
      for (let i = 0; i < count; i++) { const name = r.fstring(); this.entries.set(name, readLegacyEntry(r, info)); }
      return;
    }
    r.u64(); // seed
    if (r.u32()) { r.u64(); r.u64(); r.bytes(20); }
    let fdiOff = -1, fdiSize = 0;
    if (r.u32()) { fdiOff = r.u64(); fdiSize = r.u64(); r.bytes(20); }
    const encSize = r.u32();
    const encoded = r.bytes(encSize);
    const nonEncCount = r.u32();
    const nonEnc = [];
    for (let i = 0; i < nonEncCount; i++) nonEnc.push(readLegacyEntry(r, info));
    if (fdiOff < 0) throw new Error('Pak sem índice de diretórios (formato não suportado).');
    const fr = new Reader(this._readIndexBlob(fdiOff, fdiSize));
    const dirs = fr.u32();
    for (let d = 0; d < dirs; d++) {
      const dir = fr.fstring();
      const files = fr.u32();
      for (let f = 0; f < files; f++) {
        const fname = fr.fstring();
        const off = fr.i32();
        const full = (dir === '/' ? '' : dir.replace(/^\//, '')) + fname;
        const e = off >= 0 ? readEncodedEntry(new Reader(encoded, off), info) : nonEnc[-off - 1];
        if (e) this.entries.set(full, e);
      }
    }
  }
  list() { return [...this.entries.keys()]; }
  read(name) {
    const e = this.entries.get(name);
    if (!e) throw new Error('Arquivo não está no pak: ' + name);
    const hdr = headerSize(this.info, e.compression, e.blocks ? e.blocks.length : 0);
    if (!e.compression) {
      let data = this._readAt(e.offset + hdr, e.encrypted ? Math.ceil(e.size / 16) * 16 : e.size);
      if (e.encrypted) data = decrypt(data, this.key);
      return data.subarray(0, e.usize);
    }
    const method = this.info.version >= 8 ? (this.info.names[e.compression - 1] || '') : ({ 1: 'Zlib', 2: 'Gzip', 4: 'Oodle' }[e.compression] || '?');
    if (!/zlib|gzip/i.test(method)) throw new Error(`Compressão "${method}" não suportada neste arquivo.`);
    const parts = [];
    for (const b of e.blocks) {
      const start = this.info.version >= 5 ? e.offset + b.start : b.start;
      const len = b.end - b.start;
      let raw = this._readAt(start, e.encrypted ? Math.ceil(len / 16) * 16 : len);
      if (e.encrypted) raw = decrypt(raw, this.key).subarray(0, len);
      parts.push(/gzip/i.test(method) ? zlib.gunzipSync(raw) : zlib.inflateSync(raw));
    }
    return Buffer.concat(parts).subarray(0, e.usize);
  }
}

const sha1 = (b) => crypto.createHash('sha1').update(b).digest();

function fnv64Path(p, seed) {
  const data = Buffer.from(p.toLowerCase(), 'utf16le');
  let h = (0xcbf29ce484222325n + BigInt(seed)) & 0xffffffffffffffffn;
  for (const b of data) { h ^= BigInt(b); h = (h * 0x100000001b3n) & 0xffffffffffffffffn; }
  return h;
}

// files: [{ name: 'Projeto/Content/Localization/Game/en/Game.locres', data: Buffer }]
function writePak(outFile, files, { version = 8, v8a = false, mountPoint = '../../../' } = {}) {
  const ver = version >= 10 ? 11 : Math.max(3, version);
  const info = { version: ver, v8a: ver === 8 && v8a };
  const chunks = [];
  let pos = 0;
  const entries = [];
  for (const f of files) {
    const h = sha1(f.data);
    const hdr = [];
    const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); hdr.push(b); };
    u64(0); u64(f.data.length); u64(f.data.length);
    hdr.push(info.v8a ? Buffer.from([0]) : Buffer.alloc(4));
    hdr.push(h);
    hdr.push(Buffer.from([0]), Buffer.alloc(4));
    const hb = Buffer.concat(hdr);
    entries.push({ name: f.name, offset: pos, size: f.data.length, hash: h });
    chunks.push(hb, f.data);
    pos += hb.length + f.data.length;
  }
  const legacyEntry = (e) => {
    const b = [];
    const u64 = (v) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(v)); b.push(x); };
    u64(e.offset); u64(e.size); u64(e.size);
    b.push(info.v8a ? Buffer.from([0]) : Buffer.alloc(4));
    b.push(e.hash, Buffer.from([0]), Buffer.alloc(4));
    return Buffer.concat(b);
  };
  let index;
  const extra = [];
  const indexOffset = pos;
  if (ver < 10) {
    const parts = [fstringBuf(mountPoint)];
    const c = Buffer.alloc(4); c.writeUInt32LE(entries.length); parts.push(c);
    for (const e of entries) parts.push(fstringBuf(e.name), legacyEntry(e));
    index = Buffer.concat(parts);
  } else {
    // entradas codificadas
    const enc = []; const encOffsets = [];
    let encLen = 0;
    for (const e of entries) {
      const fits = (v) => v <= 0xffffffff;
      let bits = 0x3f & 0; // blocksize 0
      if (fits(e.size)) bits |= (1 << 30) | (1 << 29);
      if (fits(e.offset)) bits |= (1 << 31);
      const b = [];
      const u32 = (v) => { const x = Buffer.alloc(4); x.writeUInt32LE(v >>> 0); b.push(x); };
      const u64 = (v) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(BigInt(v)); b.push(x); };
      u32(bits >>> 0);
      if (fits(e.offset)) u32(e.offset); else u64(e.offset);
      if (fits(e.size)) u32(e.size); else u64(e.size);
      const buf = Buffer.concat(b);
      encOffsets.push(encLen); enc.push(buf); encLen += buf.length;
    }
    const encoded = Buffer.concat(enc);
    const seed = 0;
    // índice de hash de caminhos
    const phiParts = [];
    const cnt = Buffer.alloc(4); cnt.writeUInt32LE(entries.length); phiParts.push(cnt);
    entries.forEach((e, i) => { const b = Buffer.alloc(12); b.writeBigUInt64LE(fnv64Path(e.name, seed)); b.writeUInt32LE(encOffsets[i], 8); phiParts.push(b); });
    phiParts.push(Buffer.alloc(4));
    const phi = Buffer.concat(phiParts);
    // índice completo de diretórios
    const dirs = new Map();
    const addDir = (d) => { if (!dirs.has(d)) dirs.set(d, []); };
    addDir('/');
    entries.forEach((e, i) => {
      const slash = e.name.lastIndexOf('/');
      const dir = slash < 0 ? '/' : e.name.slice(0, slash + 1);
      // diretórios pais também precisam existir
      let p = dir;
      while (p && p !== '/') { addDir(p); const s = p.slice(0, -1).lastIndexOf('/'); p = s < 0 ? '/' : p.slice(0, s + 1); }
      addDir(dir);
      dirs.get(dir).push({ file: e.name.slice(slash + 1), off: encOffsets[i] });
    });
    const fdiParts = [];
    const dc = Buffer.alloc(4); dc.writeUInt32LE(dirs.size); fdiParts.push(dc);
    for (const [d, fl] of dirs) {
      fdiParts.push(fstringBuf(d));
      const fc = Buffer.alloc(4); fc.writeUInt32LE(fl.length); fdiParts.push(fc);
      for (const f of fl) { fdiParts.push(fstringBuf(f.file)); const o = Buffer.alloc(4); o.writeInt32LE(f.off); fdiParts.push(o); }
    }
    const fdi = Buffer.concat(fdiParts);
    // monta o índice principal (precisa saber o próprio tamanho para achar onde ficam phi/fdi)
    const build = (phiOff, fdiOff) => {
      const p = [fstringBuf(mountPoint)];
      const a = Buffer.alloc(4 + 8); a.writeUInt32LE(entries.length); a.writeBigUInt64LE(BigInt(seed), 4); p.push(a);
      const ph = Buffer.alloc(4 + 8 + 8); ph.writeUInt32LE(1); ph.writeBigUInt64LE(BigInt(phiOff), 4); ph.writeBigUInt64LE(BigInt(phi.length), 12); p.push(ph, sha1(phi));
      const fd = Buffer.alloc(4 + 8 + 8); fd.writeUInt32LE(1); fd.writeBigUInt64LE(BigInt(fdiOff), 4); fd.writeBigUInt64LE(BigInt(fdi.length), 12); p.push(fd, sha1(fdi));
      const es = Buffer.alloc(4); es.writeUInt32LE(encoded.length); p.push(es, encoded);
      p.push(Buffer.alloc(4));
      return Buffer.concat(p);
    };
    const len = build(0, 0).length;
    index = build(indexOffset + len, indexOffset + len + phi.length);
    extra.push(phi, fdi);
  }
  const footer = [];
  if (ver >= 7) footer.push(Buffer.alloc(16));
  if (ver >= 4) footer.push(Buffer.from([0]));
  const f2 = Buffer.alloc(4 + 4 + 8 + 8);
  f2.writeUInt32LE(MAGIC); f2.writeUInt32LE(ver, 4); f2.writeBigUInt64LE(BigInt(indexOffset), 8); f2.writeBigUInt64LE(BigInt(index.length), 16);
  footer.push(f2, sha1(index));
  if (ver >= 8) footer.push(Buffer.alloc((info.v8a ? 4 : 5) * 32));
  if (ver === 9) footer.push(Buffer.from([0]));
  fs.writeFileSync(outFile, Buffer.concat([...chunks, index, ...extra, ...footer]));
}

module.exports = { PakFile, writePak };
