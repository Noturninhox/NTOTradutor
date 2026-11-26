'use strict';
// Unpickler mínimo (protocolos 0-5) que cria objetos genéricos para qualquer classe.
// Usado para ler .rpyc e índices .rpa do Ren'Py sem precisar de Python.

class PyGlobal {
  constructor(module, name) { this.module = module; this.name = name; }
  get full() { return `${this.module}.${this.name}`; }
}

class PyObj {
  constructor(cls, args) {
    this.cls = cls;            // PyGlobal
    this.args = args || [];
    this.state = null;         // dict/obj com atributos
    this.items = null;         // APPENDS em subclasses de list
    this.dictitems = null;     // SETITEMS em subclasses de dict
  }
  get className() { return this.cls ? this.cls.name : '?'; }
  attr(name) {
    const s = this.state;
    if (!s) return undefined;
    if (s instanceof PyDict) return s.get(name);
    if (Array.isArray(s)) {
      for (const part of s) {
        if (part instanceof PyDict && part.has(name)) return part.get(name);
      }
    }
    return undefined;
  }
}

class PyDict {
  constructor() { this.entries = []; }
  set(k, v) {
    if (typeof k === 'string' || typeof k === 'number') {
      for (const e of this.entries) if (e[0] === k) { e[1] = v; return; }
    }
    this.entries.push([k, v]);
  }
  get(k) { for (const e of this.entries) if (e[0] === k) return e[1]; return undefined; }
  has(k) { return this.entries.some(e => e[0] === k); }
}

const MARK = Symbol('MARK');

function bytesToStr(buf) { return buf.toString('utf8'); }

function unpickle(buf) {
  let pos = 0;
  const stack = [];
  const memo = new Map();
  const metastack = [];

  const readU8 = () => buf[pos++];
  const readU16 = () => { const v = buf.readUInt16LE(pos); pos += 2; return v; };
  const readI32 = () => { const v = buf.readInt32LE(pos); pos += 4; return v; };
  const readU32 = () => { const v = buf.readUInt32LE(pos); pos += 4; return v; };
  const readU64 = () => { const v = Number(buf.readBigUInt64LE(pos)); pos += 8; return v; };
  const readBytes = (n) => { const b = buf.subarray(pos, pos + n); pos += n; return b; };
  const readLine = () => {
    let e = buf.indexOf(0x0a, pos);
    if (e < 0) e = buf.length;
    const s = buf.toString('latin1', pos, e);
    pos = e + 1;
    return s;
  };
  const popMark = () => {
    const items = stack.splice(0); // conteúdo desde o MARK
    const prev = metastack.pop();
    stack.push(...prev);
    return items;
  };
  const top = () => stack[stack.length - 1];

  function callGlobal(cls, args) {
    const full = cls instanceof PyGlobal ? cls.full : '';
    if (full === 'copy_reg._reconstructor' || full === 'copyreg._reconstructor') {
      return new PyObj(args[0], []);
    }
    if (full === '__builtin__.set' || full === 'builtins.set' || full === '__builtin__.frozenset' || full === 'builtins.frozenset') {
      return Array.isArray(args[0]) ? args[0].slice() : [];
    }
    if (full === '_codecs.encode') {
      return Buffer.from(String(args[0]), 'latin1');
    }
    if (full === '__builtin__.bytearray' || full === 'builtins.bytearray' || full === 'builtins.bytes' || full === '__builtin__.bytes') {
      const a = args[0];
      if (Buffer.isBuffer(a)) return a;
      if (typeof a === 'string') return Buffer.from(a, 'latin1');
      return Buffer.alloc(0);
    }
    if (full === 'collections.OrderedDict') {
      return new PyDict();
    }
    return new PyObj(cls, args);
  }

  function setState(obj, state) {
    if (obj instanceof PyObj) {
      obj.state = state;
    } else if (obj instanceof PyDict && state instanceof PyDict) {
      for (const [k, v] of state.entries) obj.set(k, v);
    }
  }

  for (;;) {
    if (pos >= buf.length) throw new Error('pickle: fim inesperado');
    const op = readU8();
    switch (op) {
      case 0x80: pos += 1; break;                 // PROTO
      case 0x95: pos += 8; break;                 // FRAME
      case 0x2e: return stack.pop();              // STOP
      case 0x28: metastack.push(stack.splice(0)); break; // MARK
      case 0x30: stack.pop(); break;              // POP
      case 0x31: popMark(); break;                // POP_MARK
      case 0x32: stack.push(top()); break;        // DUP
      case 0x4e: stack.push(null); break;         // NONE
      case 0x88: stack.push(true); break;         // NEWTRUE
      case 0x89: stack.push(false); break;        // NEWFALSE
      case 0x4b: stack.push(readU8()); break;     // BININT1
      case 0x4d: stack.push(readU16()); break;    // BININT2
      case 0x4a: stack.push(readI32()); break;    // BININT
      case 0x49: {                                 // INT
        const l = readLine();
        if (l === '01') stack.push(true); else if (l === '00') stack.push(false); else stack.push(parseInt(l, 10));
        break;
      }
      case 0x4c: stack.push(parseInt(readLine().replace(/L$/, ''), 10)); break; // LONG
      case 0x8a: {                                 // LONG1
        const n = readU8(); const b = readBytes(n);
        let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
        if (n && (b[n - 1] & 0x80)) v -= 1n << BigInt(n * 8);
        stack.push(Number(v)); break;
      }
      case 0x8b: {                                 // LONG4
        const n = readI32(); const b = readBytes(n);
        let v = 0n; for (let i = n - 1; i >= 0; i--) v = (v << 8n) | BigInt(b[i]);
        if (n && (b[n - 1] & 0x80)) v -= 1n << BigInt(n * 8);
        stack.push(Number(v)); break;
      }
      case 0x47: stack.push(buf.readDoubleBE(pos)); pos += 8; break; // BINFLOAT
      case 0x46: stack.push(parseFloat(readLine())); break;          // FLOAT
      case 0x53: {                                 // STRING
        let s = readLine().trim();
        s = s.slice(1, -1);
        stack.push(s.replace(/\\x([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\'));
        break;
      }
      case 0x54: { const n = readI32(); stack.push(readBytes(n).toString('latin1')); break; } // BINSTRING
      case 0x55: { const n = readU8(); stack.push(readBytes(n).toString('latin1')); break; }  // SHORT_BINSTRING
      case 0x56: {                                 // UNICODE (raw-unicode-escape)
        const s = readLine();
        stack.push(s.replace(/\\u([0-9a-f]{4})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))));
        break;
      }
      case 0x58: { const n = readU32(); stack.push(bytesToStr(readBytes(n))); break; } // BINUNICODE
      case 0x8c: { const n = readU8(); stack.push(bytesToStr(readBytes(n))); break; }  // SHORT_BINUNICODE
      case 0x8d: { const n = readU64(); stack.push(bytesToStr(readBytes(n))); break; } // BINUNICODE8
      case 0x42: { const n = readU32(); stack.push(Buffer.from(readBytes(n))); break; } // BINBYTES
      case 0x43: { const n = readU8(); stack.push(Buffer.from(readBytes(n))); break; }  // SHORT_BINBYTES
      case 0x8e: { const n = readU64(); stack.push(Buffer.from(readBytes(n))); break; } // BINBYTES8
      case 0x96: { const n = readU64(); stack.push(Buffer.from(readBytes(n))); break; } // BYTEARRAY8
      case 0x5d: stack.push([]); break;           // EMPTY_LIST
      case 0x29: stack.push([]); break;           // EMPTY_TUPLE
      case 0x7d: stack.push(new PyDict()); break; // EMPTY_DICT
      case 0x8f: stack.push([]); break;           // EMPTY_SET
      case 0x6c: stack.push(popMark()); break;    // LIST
      case 0x74: stack.push(popMark()); break;    // TUPLE
      case 0x85: stack.push([stack.pop()]); break; // TUPLE1
      case 0x86: { const b = stack.pop(); const a = stack.pop(); stack.push([a, b]); break; } // TUPLE2
      case 0x87: { const c = stack.pop(); const b = stack.pop(); const a = stack.pop(); stack.push([a, b, c]); break; } // TUPLE3
      case 0x64: {                                 // DICT
        const items = popMark(); const d = new PyDict();
        for (let i = 0; i < items.length; i += 2) d.set(items[i], items[i + 1]);
        stack.push(d); break;
      }
      case 0x91: stack.push(popMark()); break;    // FROZENSET
      case 0x61: {                                 // APPEND
        const v = stack.pop(); const l = top();
        if (Array.isArray(l)) l.push(v); else if (l instanceof PyObj) (l.items = l.items || []).push(v);
        break;
      }
      case 0x65: {                                 // APPENDS
        const items = popMark(); const l = top();
        if (Array.isArray(l)) l.push(...items); else if (l instanceof PyObj) (l.items = l.items || []).push(...items);
        break;
      }
      case 0x90: {                                 // ADDITEMS
        const items = popMark(); const l = top();
        if (Array.isArray(l)) l.push(...items);
        break;
      }
      case 0x73: {                                 // SETITEM
        const v = stack.pop(); const k = stack.pop(); const d = top();
        if (d instanceof PyDict) d.set(k, v);
        else if (d instanceof PyObj) { (d.dictitems = d.dictitems || new PyDict()).set(k, v); }
        break;
      }
      case 0x75: {                                 // SETITEMS
        const items = popMark(); const d = top();
        let target = d;
        if (d instanceof PyObj) target = d.dictitems = d.dictitems || new PyDict();
        if (target instanceof PyDict) for (let i = 0; i < items.length; i += 2) target.set(items[i], items[i + 1]);
        break;
      }
      case 0x63: {                                 // GLOBAL
        const module = readLine(); const name = readLine();
        stack.push(new PyGlobal(module, name)); break;
      }
      case 0x93: {                                 // STACK_GLOBAL
        const name = stack.pop(); const module = stack.pop();
        stack.push(new PyGlobal(module, name)); break;
      }
      case 0x52: {                                 // REDUCE
        const args = stack.pop(); const f = stack.pop();
        stack.push(callGlobal(f, Array.isArray(args) ? args : [args])); break;
      }
      case 0x81: {                                 // NEWOBJ
        const args = stack.pop(); const cls = stack.pop();
        stack.push(callGlobal(cls, Array.isArray(args) ? args : [])); break;
      }
      case 0x92: {                                 // NEWOBJ_EX
        stack.pop(); const args = stack.pop(); const cls = stack.pop();
        stack.push(callGlobal(cls, Array.isArray(args) ? args : [])); break;
      }
      case 0x69: {                                 // INST
        const module = readLine(); const name = readLine();
        const args = popMark();
        stack.push(new PyObj(new PyGlobal(module, name), args)); break;
      }
      case 0x6f: {                                 // OBJ
        const items = popMark(); const cls = items.shift();
        stack.push(callGlobal(cls, items)); break;
      }
      case 0x62: { const st = stack.pop(); setState(top(), st); break; } // BUILD
      case 0x70: memo.set(parseInt(readLine(), 10), top()); break;      // PUT
      case 0x71: memo.set(readU8(), top()); break;                      // BINPUT
      case 0x72: memo.set(readU32(), top()); break;                     // LONG_BINPUT
      case 0x94: memo.set(memo.size, top()); break;                     // MEMOIZE
      case 0x67: stack.push(memo.get(parseInt(readLine(), 10))); break; // GET
      case 0x68: stack.push(memo.get(readU8())); break;                 // BINGET
      case 0x6a: stack.push(memo.get(readU32())); break;                // LONG_BINGET
      case 0x50: stack.push(readLine()); break;                         // PERSID
      case 0x51: stack.push(stack.pop()); break;                        // BINPERSID
      case 0x82: case 0x83: case 0x84: {                                // EXT1/2/4
        const n = op === 0x82 ? 1 : op === 0x83 ? 2 : 4; pos += n;
        stack.push(new PyGlobal('ext', 'code')); break;
      }
      case 0x97: stack.push(null); break;                               // NEXT_BUFFER
      case 0x98: break;                                                 // READONLY_BUFFER
      default:
        throw new Error(`pickle: opcode desconhecido 0x${op.toString(16)} na posição ${pos - 1}`);
    }
  }
}

module.exports = { unpickle, PyObj, PyDict, PyGlobal };
