'use strict';
// GameMaker data.win: leitura das strings (STRG) e gravação de strings traduzidas.
// As strings novas são acrescentadas ao fim do arquivo (dentro do último bloco)
// e só os ponteiros da tabela STRG mudam, então nada mais no arquivo se desloca.

function parseChunks(buf) {
  if (buf.toString('latin1', 0, 4) !== 'FORM') throw new Error('data.win inválido (sem FORM)');
  const chunks = [];
  let pos = 8;
  const end = 8 + buf.readUInt32LE(4);
  while (pos + 8 <= end && pos + 8 <= buf.length) {
    const name = buf.toString('latin1', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    chunks.push({ name, headerPos: pos, dataPos: pos + 8, size });
    pos += 8 + size;
  }
  return chunks;
}

function readStrings(buf) {
  const chunks = parseChunks(buf);
  const strg = chunks.find(c => c.name === 'STRG');
  if (!strg) throw new Error('Bloco STRG não encontrado');
  const count = buf.readUInt32LE(strg.dataPos);
  const strings = [];
  for (let i = 0; i < count; i++) {
    const ptr = buf.readUInt32LE(strg.dataPos + 4 + i * 4);
    const len = buf.readUInt32LE(ptr);
    strings.push({ index: i, ptr, text: buf.toString('utf8', ptr + 4, ptr + 4 + len) });
  }
  const code = chunks.find(c => c.name === 'CODE');
  return { chunks, strg, strings, isYYC: !code || code.size === 0 };
}

// replacements: Map<index, newText>
function writeStrings(buf, replacements) {
  const { chunks, strg } = readStrings(buf);
  const last = chunks[chunks.length - 1];
  const fileEnd = last.dataPos + last.size;
  const extra = [];
  let cursor = fileEnd;
  const pad = (n) => (4 - (n % 4)) % 4;
  // alinhamento inicial
  const p0 = pad(cursor);
  if (p0) { extra.push(Buffer.alloc(p0)); cursor += p0; }
  const out = Buffer.from(buf.subarray(0, fileEnd));
  for (const [index, text] of replacements) {
    const body = Buffer.from(text, 'utf8');
    const entry = Buffer.alloc(4 + body.length + 1);
    entry.writeUInt32LE(body.length, 0); body.copy(entry, 4);
    out.writeUInt32LE(cursor, strg.dataPos + 4 + index * 4);
    extra.push(entry); cursor += entry.length;
    const p = pad(cursor);
    if (p) { extra.push(Buffer.alloc(p)); cursor += p; }
  }
  const added = cursor - fileEnd;
  out.writeUInt32LE(last.size + added, last.headerPos + 4);
  out.writeUInt32LE(out.readUInt32LE(4) + added, 4);
  return Buffer.concat([out, ...extra, buf.subarray(fileEnd)]);
}

module.exports = { readStrings, writeStrings, parseChunks };
