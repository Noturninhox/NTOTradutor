'use strict';
// Leitor dos arquivos criptografados do RPG Maker XP/VX/VX Ace (.rgssad, .rgss2a, .rgss3a).
const fs = require('../fsx');

const step = (k) => (Math.imul(k, 7) + 3) >>> 0;

function decryptData(src, key) {
  const out = Buffer.from(src);
  let k = key >>> 0;
  let i = 0;
  for (; i + 4 <= out.length; i += 4) {
    out.writeUInt32LE((out.readUInt32LE(i) ^ k) >>> 0, i);
    k = step(k);
  }
  for (let j = 0; i < out.length; i++, j++) out[i] ^= (k >>> (8 * j)) & 0xff;
  return out;
}

function readArchive(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 0, 6) !== 'RGSSAD') throw new Error('Não é um arquivo RGSSAD');
  const version = buf[7];
  const entries = [];
  if (version === 1) {
    let key = 0xDEADCAFE;
    let pos = 8;
    while (pos + 4 <= buf.length) {
      const len = (buf.readUInt32LE(pos) ^ key) >>> 0; pos += 4; key = step(key);
      const nameBytes = Buffer.alloc(len);
      for (let i = 0; i < len; i++) { nameBytes[i] = buf[pos++] ^ (key & 0xff); key = step(key); }
      const size = (buf.readUInt32LE(pos) ^ key) >>> 0; pos += 4; key = step(key);
      entries.push({ name: nameBytes.toString('utf8'), offset: pos, size, key });
      pos += size;
    }
  } else if (version === 3) {
    const key = (Math.imul(buf.readUInt32LE(8), 9) + 3) >>> 0;
    let pos = 12;
    for (;;) {
      const offset = (buf.readUInt32LE(pos) ^ key) >>> 0;
      if (offset === 0) break;
      const size = (buf.readUInt32LE(pos + 4) ^ key) >>> 0;
      const fkey = (buf.readUInt32LE(pos + 8) ^ key) >>> 0;
      const nlen = (buf.readUInt32LE(pos + 12) ^ key) >>> 0;
      pos += 16;
      const nameBytes = Buffer.alloc(nlen);
      for (let i = 0; i < nlen; i++) nameBytes[i] = buf[pos + i] ^ ((key >>> (8 * (i % 4))) & 0xff);
      pos += nlen;
      entries.push({ name: nameBytes.toString('utf8'), offset, size, key: fkey });
    }
  } else {
    throw new Error('Versão RGSSAD desconhecida: ' + version);
  }
  return {
    version,
    entries: entries.map(e => ({ name: e.name.replace(/\\/g, '/'), size: e.size,
      read: () => decryptData(buf.subarray(e.offset, e.offset + e.size), e.key) })),
  };
}

module.exports = { readArchive };
