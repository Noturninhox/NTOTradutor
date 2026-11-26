'use strict';
// Leitor/escritor de arquivos .locres da Unreal Engine (UE4 e UE5).

const MAGIC = Buffer.from([0x0E, 0x14, 0x74, 0x75, 0x67, 0x4A, 0x03, 0xFC, 0x4A, 0x15, 0x90, 0x9D, 0xC3, 0x37, 0x7F, 0x1B]);

function readFString(buf, st) {
  const len = buf.readInt32LE(st.pos); st.pos += 4;
  if (len === 0) return '';
  if (len > 0) { const s = buf.toString('latin1', st.pos, st.pos + len - 1); st.pos += len; return s; }
  const n = -len;
  const s = buf.toString('utf16le', st.pos, st.pos + (n - 1) * 2); st.pos += n * 2;
  return s;
}

function writeFString(s) {
  if (s === '') return Buffer.from([0, 0, 0, 0]);
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(s)) {
    const b = Buffer.alloc(4 + s.length + 1);
    b.writeInt32LE(s.length + 1, 0); b.write(s, 4, 'latin1');
    return b;
  }
  const b = Buffer.alloc(4 + (s.length + 1) * 2);
  b.writeInt32LE(-(s.length + 1), 0); b.write(s, 4, 'utf16le');
  return b;
}

function parse(buf) {
  const st = { pos: 0 };
  let version = 0;
  if (buf.length >= 17 && buf.subarray(0, 16).equals(MAGIC)) { version = buf[16]; st.pos = 17; }
  const res = { version, namespaces: [], strings: [], refCounts: [], entriesCount: 0 };
  if (version === 0) {
    const nsCount = buf.readUInt32LE(st.pos); st.pos += 4;
    for (let i = 0; i < nsCount; i++) {
      const ns = { name: readFString(buf, st), keys: [] };
      const kc = buf.readUInt32LE(st.pos); st.pos += 4;
      for (let j = 0; j < kc; j++) {
        const key = readFString(buf, st);
        const srcHash = buf.readUInt32LE(st.pos); st.pos += 4;
        const str = readFString(buf, st);
        res.strings.push(str);
        ns.keys.push({ key, srcHash, index: res.strings.length - 1 });
      }
      res.namespaces.push(ns);
    }
    return res;
  }
  const arrOffset = Number(buf.readBigInt64LE(st.pos)); st.pos += 8;
  if (version >= 2) { res.entriesCount = buf.readUInt32LE(st.pos); st.pos += 4; }
  // tabela de strings
  const st2 = { pos: arrOffset };
  const n = buf.readUInt32LE(st2.pos); st2.pos += 4;
  for (let i = 0; i < n; i++) {
    res.strings.push(readFString(buf, st2));
    if (version >= 2) { res.refCounts.push(buf.readInt32LE(st2.pos)); st2.pos += 4; }
  }
  const nsCount = buf.readUInt32LE(st.pos); st.pos += 4;
  for (let i = 0; i < nsCount; i++) {
    const ns = { hash: 0, name: '', keys: [] };
    if (version >= 2) { ns.hash = buf.readUInt32LE(st.pos); st.pos += 4; }
    ns.name = readFString(buf, st);
    const kc = buf.readUInt32LE(st.pos); st.pos += 4;
    for (let j = 0; j < kc; j++) {
      const k = { hash: 0 };
      if (version >= 2) { k.hash = buf.readUInt32LE(st.pos); st.pos += 4; }
      k.key = readFString(buf, st);
      k.srcHash = buf.readUInt32LE(st.pos); st.pos += 4;
      k.index = buf.readInt32LE(st.pos); st.pos += 4;
      ns.keys.push(k);
    }
    res.namespaces.push(ns);
  }
  return res;
}

function serialize(res) {
  const parts = [];
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); parts.push(b); };
  const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); parts.push(b); };
  if (res.version === 0) {
    u32(res.namespaces.length);
    for (const ns of res.namespaces) {
      parts.push(writeFString(ns.name));
      u32(ns.keys.length);
      for (const k of ns.keys) { parts.push(writeFString(k.key)); u32(k.srcHash); parts.push(writeFString(res.strings[k.index])); }
    }
    return Buffer.concat(parts);
  }
  parts.push(MAGIC, Buffer.from([res.version]));
  const offBuf = Buffer.alloc(8); parts.push(offBuf);
  if (res.version >= 2) u32(res.entriesCount);
  u32(res.namespaces.length);
  for (const ns of res.namespaces) {
    if (res.version >= 2) u32(ns.hash);
    parts.push(writeFString(ns.name));
    u32(ns.keys.length);
    for (const k of ns.keys) {
      if (res.version >= 2) u32(k.hash);
      parts.push(writeFString(k.key)); u32(k.srcHash); i32(k.index);
    }
  }
  const headLen = parts.reduce((a, b) => a + b.length, 0);
  offBuf.writeBigInt64LE(BigInt(headLen));
  u32(res.strings.length);
  res.strings.forEach((s, i) => { parts.push(writeFString(s)); if (res.version >= 2) i32(res.refCounts[i] ?? 1); });
  return Buffer.concat(parts);
}

module.exports = { parse, serialize };
