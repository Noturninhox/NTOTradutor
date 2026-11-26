'use strict';
// Leitor/escritor de Ruby Marshal 4.8 (RPG Maker XP / VX / VX Ace).
// Strings ficam como RString (bytes + ivars) para preservar tudo byte a byte.

class RSymbol { constructor(name) { this.name = name; } }
class RString {
  constructor(bytes, ivars) { this.bytes = bytes; this.ivars = ivars || null; }
  get text() { return this.bytes.toString('utf8'); }
  set text(v) { this.bytes = Buffer.from(v, 'utf8'); }
}
class RObject { constructor(cls) { this.cls = cls; this.ivars = new Map(); this.extraIvars = null; } }
class RUserDef { constructor(cls, data) { this.cls = cls; this.data = data; this.ivars = null; } }
class RUserMarshal { constructor(cls, value) { this.cls = cls; this.value = value; } }
class RHash { constructor() { this.pairs = []; this.def = undefined; this.ivars = null; } }
class RArray extends Array { }
class RFloat { constructor(v, raw) { this.value = v; this.raw = raw; } }
class RBignum { constructor(sign, bytes) { this.sign = sign; this.bytes = bytes; } }
class RRegexp { constructor(src, opts) { this.src = src; this.opts = opts; this.ivars = null; } }
class RStruct { constructor(cls, members) { this.cls = cls; this.members = members; } }
class RClassRef { constructor(type, name) { this.type = type; this.name = name; } }
class RExtended { constructor(mod, value) { this.mod = mod; this.value = value; } }
class RUClass { constructor(cls, value) { this.cls = cls; this.value = value; } }

function load(buf) {
  let pos = 0;
  if (buf[0] !== 4 || buf[1] !== 8) throw new Error('Marshal: versão não suportada');
  pos = 2;
  const symbols = [];
  const objects = [];

  const byte = () => buf[pos++];
  function readInt() {
    let c = buf.readInt8(pos++);
    if (c === 0) return 0;
    if (c > 4) return c - 5;
    if (c < -4) return c + 5;
    if (c > 0) {
      let x = 0;
      for (let i = 0; i < c; i++) x |= buf[pos++] << (8 * i);
      return x >>> 0 === x ? x : x >>> 0;
    }
    c = -c;
    let x = -1;
    for (let i = 0; i < c; i++) {
      x &= ~(0xff << (8 * i));
      x |= buf[pos++] << (8 * i);
    }
    return x;
  }
  function readBytes() { const n = readInt(); const b = Buffer.from(buf.subarray(pos, pos + n)); pos += n; return b; }
  function readSymbolBody() { const s = new RSymbol(readBytes().toString('utf8')); symbols.push(s); return s; }
  function readSymbol() {
    const t = byte();
    if (t === 0x3a) return readSymbolBody();          // ':'
    if (t === 0x3b) return symbols[readInt()];        // ';'
    if (t === 0x49) {                                  // 'I' símbolo com encoding
      const s = readSymbol();
      const n = readInt(); for (let i = 0; i < n; i++) { readSymbol(); read(); }
      return s;
    }
    throw new Error('Marshal: símbolo esperado, tipo ' + String.fromCharCode(t));
  }
  function register(o) { objects.push(o); return o; }

  function read() {
    const t = byte();
    switch (t) {
      case 0x30: return null;                 // '0'
      case 0x54: return true;                 // 'T'
      case 0x46: return false;                // 'F'
      case 0x69: return readInt();            // 'i'
      case 0x3a: return readSymbolBody();     // ':'
      case 0x3b: return symbols[readInt()];   // ';'
      case 0x40: return objects[readInt()];   // '@'
      case 0x49: {                            // 'I'
        const idx = objects.length;
        const o = read();
        const n = readInt();
        const iv = [];
        for (let i = 0; i < n; i++) { const k = readSymbol(); iv.push([k, read()]); }
        if (o instanceof RString || o instanceof RRegexp || o instanceof RUserDef || o instanceof RHash) o.ivars = iv;
        else if (o instanceof RObject) o.extraIvars = iv;
        void idx;
        return o;
      }
      case 0x22: return register(new RString(readBytes()));    // '"'
      case 0x66: {                                               // 'f'
        const raw = readBytes().toString('latin1');
        const v = raw === 'inf' ? Infinity : raw === '-inf' ? -Infinity : raw === 'nan' ? NaN : parseFloat(raw);
        return register(new RFloat(v, raw));
      }
      case 0x6c: {                                               // 'l'
        const sign = String.fromCharCode(byte());
        const n = readInt();
        const b = Buffer.from(buf.subarray(pos, pos + n * 2)); pos += n * 2;
        return register(new RBignum(sign, b));
      }
      case 0x5b: {                                               // '['
        const a = new RArray(); register(a);
        const n = readInt();
        for (let i = 0; i < n; i++) a.push(read());
        return a;
      }
      case 0x7b: case 0x7d: {                                    // '{' '}'
        const h = new RHash(); register(h);
        const n = readInt();
        for (let i = 0; i < n; i++) { const k = read(); const v = read(); h.pairs.push([k, v]); }
        if (t === 0x7d) h.def = read();
        return h;
      }
      case 0x6f: {                                               // 'o'
        const cls = readSymbol();
        const o = new RObject(cls.name); register(o);
        const n = readInt();
        for (let i = 0; i < n; i++) { const k = readSymbol(); o.ivars.set(k.name, read()); }
        return o;
      }
      case 0x75: {                                               // 'u'
        const cls = readSymbol();
        return register(new RUserDef(cls.name, readBytes()));
      }
      case 0x55: {                                               // 'U'
        const cls = readSymbol();
        const u = new RUserMarshal(cls.name, null); register(u);
        u.value = read();
        return u;
      }
      case 0x2f: {                                               // '/'
        const src = readBytes(); const opts = byte();
        return register(new RRegexp(src, opts));
      }
      case 0x53: {                                               // 'S'
        const cls = readSymbol();
        const s = new RStruct(cls.name, []); register(s);
        const n = readInt();
        for (let i = 0; i < n; i++) { const k = readSymbol(); s.members.push([k.name, read()]); }
        return s;
      }
      case 0x63: case 0x6d: case 0x4d: {                         // 'c' 'm' 'M'
        return register(new RClassRef(String.fromCharCode(t), readBytes().toString('utf8')));
      }
      case 0x65: { const mod = readSymbol(); return new RExtended(mod.name, read()); } // 'e'
      case 0x43: { const cls = readSymbol(); return new RUClass(cls.name, read()); }    // 'C'
      case 0x64: throw new Error('Marshal: objeto de dados (d) não suportado');
      default: throw new Error(`Marshal: tipo desconhecido 0x${t.toString(16)} em ${pos - 1}`);
    }
  }
  return read();
}

function dump(value) {
  const chunks = [];
  const symIndex = new Map();
  const push = (b) => chunks.push(Buffer.isBuffer(b) ? b : Buffer.from(b));
  const byte = (c) => push(Buffer.from([c]));

  function writeInt(n) {
    if (n === 0) return byte(0);
    if (n > 0 && n < 123) return byte(n + 5);
    if (n < 0 && n > -124) return byte((n - 5) & 0xff);
    const out = [];
    let x = n;
    for (let i = 0; i < 4; i++) {
      out.push(x & 0xff);
      x >>= 8;
      if ((n >= 0 && x === 0) || (n < 0 && x === -1)) break;
    }
    byte(n >= 0 ? out.length : (-out.length) & 0xff);
    push(Buffer.from(out));
  }
  function writeBytes(b) { writeInt(b.length); push(b); }
  function writeSymbol(name) {
    if (symIndex.has(name)) { byte(0x3b); writeInt(symIndex.get(name)); return; }
    symIndex.set(name, symIndex.size);
    byte(0x3a); writeBytes(Buffer.from(name, 'utf8'));
  }
  function writeIvars(iv) {
    writeInt(iv.length);
    for (const [k, v] of iv) { writeSymbol(k instanceof RSymbol ? k.name : k); write(v); }
  }

  function write(v) {
    if (v === null || v === undefined) return byte(0x30);
    if (v === true) return byte(0x54);
    if (v === false) return byte(0x46);
    if (typeof v === 'number') {
      if (Number.isInteger(v) && v >= -0x40000000 && v < 0x40000000) { byte(0x69); return writeInt(v); }
      return write(new RFloat(v, String(v)));
    }
    if (v instanceof RSymbol) return writeSymbol(v.name);
    if (v instanceof RString) {
      if (v.ivars && v.ivars.length) byte(0x49);
      byte(0x22); writeBytes(v.bytes);
      if (v.ivars && v.ivars.length) writeIvars(v.ivars);
      return;
    }
    if (v instanceof RFloat) { byte(0x66); return writeBytes(Buffer.from(v.raw, 'latin1')); }
    if (v instanceof RBignum) { byte(0x6c); byte(v.sign.charCodeAt(0)); writeInt(v.bytes.length / 2); return push(v.bytes); }
    if (Array.isArray(v)) { byte(0x5b); writeInt(v.length); for (const x of v) write(x); return; }
    if (v instanceof RHash) {
      if (v.ivars && v.ivars.length) byte(0x49);
      byte(v.def !== undefined ? 0x7d : 0x7b); writeInt(v.pairs.length);
      for (const [k, x] of v.pairs) { write(k); write(x); }
      if (v.def !== undefined) write(v.def);
      if (v.ivars && v.ivars.length) writeIvars(v.ivars);
      return;
    }
    if (v instanceof RObject) {
      if (v.extraIvars && v.extraIvars.length) byte(0x49);
      byte(0x6f); writeSymbol(v.cls); writeInt(v.ivars.size);
      for (const [k, x] of v.ivars) { writeSymbol(k); write(x); }
      if (v.extraIvars && v.extraIvars.length) writeIvars(v.extraIvars);
      return;
    }
    if (v instanceof RUserDef) {
      if (v.ivars && v.ivars.length) byte(0x49);
      byte(0x75); writeSymbol(v.cls); writeBytes(v.data);
      if (v.ivars && v.ivars.length) writeIvars(v.ivars);
      return;
    }
    if (v instanceof RUserMarshal) { byte(0x55); writeSymbol(v.cls); return write(v.value); }
    if (v instanceof RRegexp) {
      if (v.ivars && v.ivars.length) byte(0x49);
      byte(0x2f); writeBytes(v.src); byte(v.opts);
      if (v.ivars && v.ivars.length) writeIvars(v.ivars);
      return;
    }
    if (v instanceof RStruct) {
      byte(0x53); writeSymbol(v.cls); writeInt(v.members.length);
      for (const [k, x] of v.members) { writeSymbol(k); write(x); }
      return;
    }
    if (v instanceof RClassRef) { byte(v.type.charCodeAt(0)); return writeBytes(Buffer.from(v.name, 'utf8')); }
    if (v instanceof RExtended) { byte(0x65); writeSymbol(v.mod); return write(v.value); }
    if (v instanceof RUClass) { byte(0x43); writeSymbol(v.cls); return write(v.value); }
    throw new Error('Marshal: não sei gravar ' + (v && v.constructor && v.constructor.name));
  }

  push(Buffer.from([4, 8]));
  write(value);
  return Buffer.concat(chunks);
}

module.exports = { load, dump, RString, RObject, RSymbol, RHash, RUserDef };
