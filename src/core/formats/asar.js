'use strict';
// Arquivo .asar (Electron). Leitura e regravação próprias, sempre com "/" nos caminhos:
// a biblioteca @electron/asar procura com o separador do sistema e no Windows não achava "data/scenario/x.ks".
// Regravar aqui também evita desempacotar o jogo inteiro numa pasta temporária.
const fs = require('../fsx');
const crypto = require('crypto');

const BLOCK = 4 * 1024 * 1024;

function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    if (fs.readSync(fd, head, 0, 16, 0) < 16 || head.readUInt32LE(0) !== 4) throw new Error('não é um .asar válido');
    const pickle = head.readUInt32LE(4), len = head.readUInt32LE(12);
    if (len + 8 > pickle || 8 + pickle > size) throw new Error('.asar corrompido');
    const json = Buffer.alloc(len);
    fs.readSync(fd, json, 0, len, 16);
    return { header: JSON.parse(json.toString('utf8')), dataStart: 8 + pickle, size };
  } finally { fs.closeSync(fd); }
}

class Asar {
  constructor(file) {
    this.file = file;
    Object.assign(this, readHeader(file));
    this.entries = new Map(); // caminho com "/" -> nó do índice
    const walk = (node, prefix) => {
      for (const [name, n] of Object.entries(node.files)) {
        if (n.files) walk(n, `${prefix}${name}/`);
        else if (n.link === undefined) this.entries.set(prefix + name, n);
      }
    };
    walk(this.header, '');
  }

  list() { return [...this.entries.keys()]; }
  has(p) { return this.entries.has(p); }
  // "unpacked" = o conteúdo fica fora, na pasta app.asar.unpacked
  isUnpacked(p) { return !!(this.entries.get(p) || {}).unpacked; }

  read(p) {
    const n = this.entries.get(p);
    if (!n || n.unpacked) throw new Error(`"${p}" não está dentro do .asar`);
    const buf = Buffer.alloc(n.size);
    const fd = fs.openSync(this.file, 'r');
    try { fs.readSync(fd, buf, 0, n.size, this.dataStart + Number(n.offset)); } finally { fs.closeSync(fd); }
    return buf;
  }

  // Grava uma cópia em "out" trocando o conteúdo de alguns arquivos (Map caminho -> Buffer).
  // Os dados originais são copiados como estão e os novos entram no fim.
  writeTo(out, changes) {
    const header = structuredClone(this.header);
    const dataLen = this.size - this.dataStart;
    let offset = dataLen;
    for (const [p, data] of changes) {
      const node = p.split('/').reduce((n, part) => n.files[part], header);
      node.size = data.length;
      node.offset = String(offset);
      if (node.integrity) {
        const blocks = [];
        const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
        for (let i = 0; i < data.length || i === 0; i += BLOCK) blocks.push(sha(data.subarray(i, i + BLOCK)));
        node.integrity = { algorithm: 'SHA256', hash: sha(data), blockSize: BLOCK, blocks };
      }
      offset += data.length;
    }
    const json = Buffer.from(JSON.stringify(header), 'utf8');
    const padded = (json.length + 3) & ~3;
    const head = Buffer.alloc(16 + padded);
    head.writeUInt32LE(4, 0);
    head.writeUInt32LE(8 + padded, 4);
    head.writeUInt32LE(4 + padded, 8);
    head.writeUInt32LE(json.length, 12);
    json.copy(head, 16);

    const src = fs.openSync(this.file, 'r');
    const dst = fs.openSync(out, 'w');
    try {
      fs.writeSync(dst, head);
      const buf = Buffer.alloc(BLOCK);
      for (let at = 0; at < dataLen;) {
        const n = fs.readSync(src, buf, 0, Math.min(BLOCK, dataLen - at), this.dataStart + at);
        if (!n) throw new Error('.asar incompleto');
        fs.writeSync(dst, buf, 0, n);
        at += n;
      }
      for (const data of changes.values()) if (data.length) fs.writeSync(dst, data);
    } finally { fs.closeSync(src); fs.closeSync(dst); }
  }
}

module.exports = { Asar };
