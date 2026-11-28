'use strict';
// PlatinumGames (NieR:Automata): contêiner DAT ("DAT\0") e textos TMD/SMD (UTF-16).
// Conforme o att (micktu): TMD = n × (tamId, id, tamTexto, texto) com tamanhos em caracteres
// (incluindo o \0); SMD = n × (id de 0x44 caracteres, texto de 0x400 caracteres).

function parseDat(b) {
  if (b.length < 32 || b.readUInt32LE(0) !== 0x00544144) throw new Error('Não é um DAT');
  const n = b.readUInt32LE(4);
  const offs = b.readUInt32LE(8), exts = b.readUInt32LE(12), names = b.readUInt32LE(16), sizes = b.readUInt32LE(20);
  const nameLen = b.readUInt32LE(names);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const s = names + 4 + i * nameLen;
    const z = b.indexOf(0, s);
    entries.push({
      index: i,
      name: b.toString('latin1', s, Math.min(z < 0 ? s + nameLen : z, s + nameLen)),
      offset: b.readUInt32LE(offs + i * 4),
      size: b.readUInt32LE(sizes + i * 4),
    });
  }
  return { entries, offs, sizes, exts };
}

const datRead = (b, e) => b.subarray(e.offset, e.offset + e.size);

// Como o att: os arquivos novos vão para o fim e a tabela de posições/tamanhos é atualizada.
function datInject(b, replacements) {
  const d = parseDat(b);
  const out = [Buffer.from(b)];
  let pos = b.length;
  const head = out[0];
  for (const [idx, data] of replacements) {
    const pad = (16 - (pos % 16)) % 16;
    if (pad) { out.push(Buffer.alloc(pad)); pos += pad; }
    head.writeUInt32LE(pos, d.offs + idx * 4);
    head.writeUInt32LE(data.length, d.sizes + idx * 4);
    out.push(data); pos += data.length;
  }
  return Buffer.concat(out);
}

const u16 = (b, o, chars) => { let s = b.toString('utf16le', o, o + chars * 2); const z = s.indexOf('\0'); return z >= 0 ? s.slice(0, z) : s; };

function parseTmd(b) {
  const n = b.readUInt32LE(0);
  const list = [];
  let p = 4;
  for (let i = 0; i < n; i++) {
    const il = b.readUInt32LE(p); p += 4;
    const id = u16(b, p, il); p += il * 2;
    const vl = b.readUInt32LE(p); p += 4;
    const text = u16(b, p, vl); p += vl * 2;
    list.push({ id, text });
  }
  return list;
}

function buildTmd(list) {
  const parts = [Buffer.alloc(4)];
  parts[0].writeUInt32LE(list.length);
  for (const { id, text } of list) {
    for (const s of [id, text]) {
      const l = Buffer.alloc(4); l.writeUInt32LE(s.length + 1);
      parts.push(l, Buffer.from(s + '\0', 'utf16le'));
    }
  }
  return Buffer.concat(parts);
}

const SMD_ID = 0x44, SMD_TEXT = 0x400;
function parseSmd(b) {
  const n = b.readUInt32LE(0);
  const list = [];
  for (let i = 0, p = 4; i < n; i++, p += (SMD_ID + SMD_TEXT) * 2) list.push({ id: u16(b, p, SMD_ID), text: u16(b, p + SMD_ID * 2, SMD_TEXT) });
  return list;
}

function buildSmd(list) {
  const out = Buffer.alloc(4 + list.length * (SMD_ID + SMD_TEXT) * 2);
  out.writeUInt32LE(list.length);
  list.forEach(({ id, text }, i) => {
    const p = 4 + i * (SMD_ID + SMD_TEXT) * 2;
    out.write(id.slice(0, SMD_ID - 1), p, 'utf16le');
    out.write(text.slice(0, SMD_TEXT - 1), p + SMD_ID * 2, 'utf16le');
  });
  return out;
}

module.exports = { parseDat, datRead, datInject, parseTmd, buildTmd, parseSmd, buildSmd, SMD_TEXT };
