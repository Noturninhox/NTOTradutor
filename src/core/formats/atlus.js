'use strict';
// Formatos da Atlus (Persona 3 Portable / 4 Golden / 5 Royal):
//  - BMD  (MessageScript v1, "MSG1"/"1GSM"/"MSG0")  -> falas, opções de escolha e nomes
//  - BF   (FlowScript "FLW0"), que leva um BMD embutido na seção 3
//  - PAK/BIN/ARC (contêineres simples com nome + tamanho)
// Baseado na documentação do Atlus-Script-Tools (TGEnigma) e PersonaEditor.

// ---------- texto ----------
// Bytes do jogo <-> texto editável. Códigos de controle viram [F:xx xx ...] e caracteres
// de 2 bytes que não são ASCII viram [C:xxxx]; esses blocos são protegidos na tradução.
function decodeText(b) {
  let s = '';
  for (let i = 0; i < b.length;) {
    const c = b[i];
    if ((c & 0xF0) === 0xF0) {
      const len = 2 + Math.max(0, ((c & 0x0F) - 1) * 2);
      s += '[F:' + [...b.subarray(i, i + len)].map(x => x.toString(16).padStart(2, '0').toUpperCase()).join(' ') + ']';
      i += len;
    } else if (c === 0x0A) { s += '\n'; i++; }
    else if (c >= 0x80) {
      s += '[C:' + ((c << 8) | (b[i + 1] ?? 0)).toString(16).padStart(4, '0').toUpperCase() + ']';
      i += 2;
    } else if (c === 0) { i++; }
    else if (c === 0x5B) { s += '[[]'; i++; } // '[' literal
    else { s += String.fromCharCode(c); i++; }
  }
  return s;
}

function encodeText(s) {
  const out = [];
  const re = /\[F:([0-9A-Fa-f ]+)\]|\[C:([0-9A-Fa-f]{4})\]|\[\[\]/g;
  let last = 0, m;
  const plain = (t) => {
    for (const ch of t) {
      const cp = ch.codePointAt(0);
      if (ch === '\n') out.push(0x0A);
      else if (ch === '\r') continue;
      else if (cp >= 0x20 && cp < 0x7F) out.push(cp);
      else out.push(0x3F); // '?': a fonte do jogo não tem esse caractere
    }
  };
  while ((m = re.exec(s))) {
    plain(s.slice(last, m.index));
    if (m[1]) m[1].trim().split(/\s+/).forEach(h => out.push(parseInt(h, 16)));
    else if (m[2]) { const v = parseInt(m[2], 16); out.push(v >> 8, v & 0xFF); }
    else out.push(0x5B);
    last = re.lastIndex;
  }
  plain(s.slice(last));
  return Buffer.from(out);
}

// ---------- tabela de realocação ----------
function relocEncode(locs, base) {
  const t = [];
  let prev = 0;
  for (let i = 0; i < locs.length;) {
    let run = 0;
    while (i + run < locs.length && locs[i + run] - base === prev + 4 * (run + 1)) run++;
    if (run < 2) {
      const r = locs[i] - prev - base;
      if (r < 0 || r > 0xFFFF || (r & 1)) throw new Error('Texto grande demais para a tabela de ponteiros do BMD');
      if ((r & 1) === 0 && (r >> 1) <= 0xFF) t.push(r >> 1);
      else { t.push(((r & 0xFF) + 1) & 0xFF, (r >> 8) & 0xFF); }
      prev += r; i++;
      continue;
    }
    while (run >= 2) {
      const n = Math.min(run, 33);
      t.push(((n - 2) << 3) | 7);
      prev += n * 4; run -= n; i += n;
    }
  }
  return Buffer.from(t);
}

function relocDecode(t, base) {
  const locs = [];
  let prev = 0;
  for (let i = 0; i < t.length; i++) {
    let r = t[i];
    if (r & 1) {
      if ((r & 7) === 7) {
        const n = 2 + ((r & 0xF8) >> 3);
        for (let j = 0; j < n; j++) { locs.push(base + prev + 4); prev += 4; }
        continue;
      }
      r = (r - 1) | (t[++i] << 8);
    } else r <<= 1;
    locs.push(base + prev + r);
    prev += r;
  }
  return locs;
}

// ---------- BMD ----------
const HDR = 32;
function isBmd(b, off = 0) {
  if (b.length < off + HDR) return false;
  const m = b.toString('latin1', off + 8, off + 12);
  return (m === 'MSG1' || m === '1GSM' || m === 'MSG0') && b[off] === 7;
}

function parseBmd(buf) {
  const magic = buf.toString('latin1', 8, 12);
  const be = magic === '1GSM';
  const v0 = magic === 'MSG0';
  const r32 = (o) => (be ? buf.readInt32BE(o) : buf.readInt32LE(o));
  const r16 = (o) => (be ? buf.readInt16BE(o) : buf.readInt16LE(o));
  const ru16 = (o) => (be ? buf.readUInt16BE(o) : buf.readUInt16LE(o));
  const hdr = {
    userId: r16(2), fileSize: r32(4), extSize: r32(12), dialogCount: r32(24),
    relocated: buf[28] !== 0, reserved: buf[29], version: r16(30), magic, be, v0,
  };
  const reloc = hdr.relocated;
  const resolve = (val, fieldPos) => (reloc ? fieldPos - HDR + val : val);
  const nameAt = (o) => { const e = buf.indexOf(0, o); return buf.toString('latin1', o, Math.min(e < 0 ? o + 24 : e, o + 24)); };
  const dialogs = [];
  const firstByRaw = new Map();
  let p = HDR;
  for (let i = 0; i < hdr.dialogCount; i++, p += 8) {
    const kind = r32(p);
    const raw = r32(p + 4);
    const d = { kind, sharedWith: null };
    if (raw === 0) { d.empty = true; dialogs.push(d); continue; }
    if (firstByRaw.has(raw) && !reloc) d.sharedWith = firstByRaw.get(raw);
    else firstByRaw.set(raw, i);
    const at = HDR + resolve(raw, p + 4);
    d.name = nameAt(at);
    if (kind === 0) {
      d.pageCount = r16(at + 24); d.speakerId = ru16(at + 26);
      d.pages = [];
      if (d.pageCount > 0) {
        const addrs = [];
        for (let k = 0; k < d.pageCount; k++) addrs.push(resolve(r32(at + 28 + k * 4), at + 28 + k * 4));
        const sizePos = at + 28 + d.pageCount * 4;
        let size = r32(sizePos);
        if (reloc || size < 0 || size > (1 << 24)) size = be ? buf.readInt32LE(sizePos) : buf.readInt32BE(sizePos);
        const bufStart = sizePos + 4, bufEnd = bufStart + size;
        for (let k = 0; k < addrs.length; k++) {
          const s = HDR + addrs[k];
          let e = k + 1 < addrs.length ? HDR + addrs[k + 1] : bufEnd;
          while (e > s && buf[e - 1] === 0) e--;
          d.pages.push(Buffer.from(buf.subarray(s, e)));
        }
        d.omitTerminator = buf[bufEnd - 1] !== 0;
      }
    } else if (kind === 1) {
      d.ext = r16(at + 24); d.optionCount = r16(at + 26); d.pattern = r16(at + 28); d.res = r16(at + 30);
      d.pages = [];
      const addrs = [];
      for (let k = 0; k < d.optionCount; k++) addrs.push(resolve(r32(at + 32 + k * 4), at + 32 + k * 4));
      for (const a of addrs) { const s = HDR + a; let e = buf.indexOf(0, s); if (e < 0) e = buf.length; d.pages.push(Buffer.from(buf.subarray(s, e))); }
    } else throw new Error('Tipo de diálogo desconhecido: ' + kind);
    dialogs.push(d);
  }
  // tabela de falantes
  const spPos = p;
  const arr = r32(spPos), count = r32(spPos + 4);
  const speakers = [];
  if (arr) {
    const arrAt = HDR + resolve(arr, spPos);
    for (let k = 0; k < count; k++) {
      const fp = arrAt + k * 4;
      const a = HDR + resolve(r32(fp), fp);
      let e = buf.indexOf(0, a); if (e < 0) e = buf.length;
      speakers.push(Buffer.from(buf.subarray(a, e)));
    }
  }
  hdr.speakerArray = !!arr;
  return { hdr, dialogs, speakers };
}

function buildBmd(bmd) {
  const { hdr, dialogs, speakers } = bmd;
  const be = hdr.be;
  const chunks = [];
  let pos = 0;
  const locs = [];
  const fix = []; // {at, value(): number}
  const w32 = (b, o, v) => (be ? b.writeInt32BE(v, o) : b.writeInt32LE(v, o));
  const w16 = (b, o, v) => (be ? b.writeInt16BE(v, o) : b.writeInt16LE(v, o));
  const wu16 = (b, o, v) => (be ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o));
  const emit = (b) => { chunks.push(b); pos += b.length; return pos - b.length; };
  const align = () => { const pad = (4 - (pos & 3)) & 3; if (pad) emit(Buffer.alloc(pad)); };

  const header = Buffer.alloc(HDR);
  emit(header);
  const dh = Buffer.alloc(dialogs.length * 8);
  const dhAt = emit(dh);
  const spHdr = Buffer.alloc(hdr.v0 ? 8 : 16);
  const spAt = emit(spHdr);
  const dialogAddr = [];
  dialogs.forEach((d, i) => {
    w32(dh, i * 8, d.kind);
    if (d.empty) { dialogAddr.push(0); return; }
    align();
    const start = pos;
    dialogAddr.push(start - HDR);
    const pages = d.pages;
    const isMsg = d.kind === 0;
    const headLen = isMsg ? 0x1C : 0x20;
    const body = [];
    let text = [];
    const pageOffs = [];
    let cur = headLen + pages.length * 4 + 4;
    if (isMsg && pages.length === 0) {
      const h = Buffer.alloc(0x1C); h.write(d.name.slice(0, 24), 0, 'latin1'); w16(h, 24, 0); wu16(h, 26, d.speakerId ?? 0);
      emit(h); return;
    }
    for (const pg of pages) {
      pageOffs.push(cur);
      text.push(pg); cur += pg.length;
      if (!isMsg) { text.push(Buffer.from([0])); cur += 1; }
    }
    if (!(isMsg && d.omitTerminator)) { text.push(Buffer.from([0])); cur += 1; }
    const textBuf = Buffer.concat(text);
    const h = Buffer.alloc(headLen + pages.length * 4 + 4);
    h.write(d.name.slice(0, 24), 0, 'latin1');
    if (isMsg) { w16(h, 24, pages.length); wu16(h, 26, d.speakerId); }
    else { w16(h, 24, d.ext); w16(h, 26, pages.length); w16(h, 28, d.pattern); w16(h, 30, d.res); }
    pageOffs.forEach((o, k) => { w32(h, headLen + k * 4, start - HDR + o); locs.push(start + headLen + k * 4); });
    w32(h, headLen + pages.length * 4, textBuf.length);
    body.push(h, textBuf);
    emit(Buffer.concat(body));
  });
  // cabeçalhos de diálogo (repetição de nome continua apontando para o primeiro, como no original)
  dialogs.forEach((d, i) => {
    if (d.empty) return;
    const target = d.sharedWith !== null && d.sharedWith !== undefined ? dialogAddr[d.sharedWith] : dialogAddr[i];
    w32(dh, i * 8 + 4, target);
    locs.push(dhAt + i * 8 + 4);
  });
  // falantes
  locs.push(spAt);
  w32(spHdr, 4, speakers.length);
  if (speakers.length || hdr.speakerArray) {
    align();
    const arr = Buffer.alloc(speakers.length * 4);
    const arrAt = emit(arr);
    w32(spHdr, 0, arrAt - HDR);
    speakers.forEach((s, k) => {
      const at = emit(Buffer.concat([s, Buffer.from([0])]));
      w32(arr, k * 4, at - HDR);
      locs.push(arrAt + k * 4);
    });
  }
  locs.sort((a, b) => a - b);
  align();
  const rt = relocEncode(locs, HDR);
  const rtAt = emit(rt);
  // cabeçalho
  header[0] = 7; header[1] = 0;
  w16(header, 2, hdr.userId);
  w32(header, 4, pos);
  header.write(hdr.magic, 8, 'latin1');
  w32(header, 12, hdr.extSize || 0);
  w32(header, 16, rtAt);
  w32(header, 20, rt.length);
  w32(header, 24, dialogs.length);
  header[28] = 0;
  header[29] = hdr.reserved;
  w16(header, 30, hdr.version);
  return Buffer.concat(chunks);
}

// ---------- BF ----------
function isBf(b, off = 0) {
  if (b.length < off + 32) return false;
  const m = b.toString('latin1', off + 8, off + 12);
  return m === 'FLW0' || m === '0WLF';
}

function bfMessage(buf) {
  const be = buf.toString('latin1', 8, 12) === '0WLF';
  const r32 = (o) => (be ? buf.readInt32BE(o) : buf.readInt32LE(o));
  const count = r32(0x10);
  for (let i = 0; i < count; i++) {
    const h = 0x20 + i * 16;
    if (r32(h) === 3) {
      const size = r32(h + 4) * r32(h + 8), at = r32(h + 12);
      if (size <= 0) return null;
      return { index: i, at, size, be, data: buf.subarray(at, at + size) };
    }
  }
  return null;
}

function bfReplaceMessage(buf, newMsg) {
  const sec = bfMessage(buf);
  if (!sec) throw new Error('BF sem seção de mensagens');
  const { be, at, size } = sec;
  const r32 = (b, o) => (be ? b.readInt32BE(o) : b.readInt32LE(o));
  const w32 = (b, o, v) => (be ? b.writeInt32BE(v, o) : b.writeInt32LE(v, o));
  const delta = newMsg.length - size;
  const out = Buffer.concat([buf.subarray(0, at), newMsg, buf.subarray(at + size)]);
  const count = r32(out, 0x10);
  for (let i = 0; i < count; i++) {
    const h = 0x20 + i * 16;
    if (i === sec.index) { w32(out, h + 4, 1); w32(out, h + 8, newMsg.length); }
    else if (r32(out, h + 12) > at) w32(out, h + 12, r32(out, h + 12) + delta);
  }
  w32(out, 4, r32(out, 4) + delta);
  return out;
}

// ---------- PAK / BIN ----------
const okName = (s) => s.length > 0 && /^[\x20-\x7E]+$/.test(s);

function tryNew(buf, nameLen, be) {
  if (buf.length < 4) return null;
  const r32 = (o) => (be ? buf.readInt32BE(o) : buf.readInt32LE(o));
  const count = r32(0);
  if (count <= 0 || count > 10000) return null;
  const entries = [];
  let p = 4;
  for (let i = 0; i < count; i++) {
    if (p + nameLen + 4 > buf.length) return null;
    const raw = buf.subarray(p, p + nameLen);
    const z = raw.indexOf(0);
    const name = raw.toString('latin1', 0, z < 0 ? nameLen : z);
    if (!okName(name)) return null;
    const size = r32(p + nameLen);
    if (size < 0 || p + nameLen + 4 + size > buf.length) return null;
    entries.push({ name, rawName: Buffer.from(raw), data: buf.subarray(p + nameLen + 4, p + nameLen + 4 + size) });
    p += nameLen + 4 + size;
  }
  if (p !== buf.length) return null;
  return { type: 'new', nameLen, be, entries };
}

function tryOld(buf) {
  if (buf.length < 0x100) return null;
  const entries = [];
  let p = 0;
  while (p < buf.length - 0x100) {
    const raw = buf.subarray(p, p + 252);
    const z = raw.indexOf(0);
    const name = raw.toString('latin1', 0, z < 0 ? 252 : z);
    if (!okName(name)) return null;
    const size = buf.readInt32LE(p + 252);
    if (size < 0 || p + 256 + size > buf.length) return null;
    entries.push({ name, rawName: Buffer.from(raw), data: buf.subarray(p + 256, p + 256 + size) });
    p += 256 + size;
    p += (0x40 - (p % 0x40)) % 0x40;
  }
  if (!entries.length) return null;
  return { type: 'old', entries };
}

function parsePak(buf) {
  return tryNew(buf, 0x20, false) || tryNew(buf, 0x18, false) || tryNew(buf, 0xFC, false)
    || tryNew(buf, 0x20, true) || tryNew(buf, 0x18, true) || tryOld(buf);
}

function buildPak(pak) {
  const parts = [];
  if (pak.type === 'new') {
    const w32 = (v) => { const b = Buffer.alloc(4); pak.be ? b.writeInt32BE(v) : b.writeInt32LE(v); return b; };
    parts.push(w32(pak.entries.length));
    // se todos os tamanhos originais eram múltiplos de 0x20, mantém esse alinhamento
    const aligned = pak.entries.every(e => (e.origSize ?? e.data.length) % 0x20 === 0);
    for (const e of pak.entries) {
      let data = e.data;
      if (aligned && data.length % 0x20) data = Buffer.concat([data, Buffer.alloc(0x20 - (data.length % 0x20))]);
      parts.push(e.rawName, w32(data.length), data);
    }
  } else {
    let pos = 0;
    for (const e of pak.entries) {
      const sz = Buffer.alloc(4); sz.writeInt32LE(e.data.length);
      parts.push(e.rawName, sz, e.data); pos += 256 + e.data.length;
      const pad = (0x40 - (pos % 0x40)) % 0x40;
      if (pad) { parts.push(Buffer.alloc(pad)); pos += pad; }
    }
    parts.push(Buffer.alloc(0x100));
  }
  return Buffer.concat(parts);
}

// Procura texto em qualquer formato Atlus (recursivo). visitor(textUnit) devolve o texto novo ou undefined.
// Retorna o buffer novo (ou null se nada mudou).
function hasMsgMagic(buf) {
  return buf.indexOf('MSG1') >= 0 || buf.indexOf('1GSM') >= 0 || buf.indexOf('MSG0') >= 0;
}

function processBmd(buf, where, visit) {
  const bmd = parseBmd(buf);
  let changed = false;
  bmd.dialogs.forEach((d) => {
    if (d.empty || !d.pages) return;
    d.pages = d.pages.map((pg, k) => {
      const t = decodeText(pg);
      const nt = visit({ text: t, kind: d.kind === 1 ? 'choice' : 'message', where, dialog: d.name, page: k });
      if (nt === undefined || nt === t) return pg;
      changed = true;
      return encodeText(nt);
    });
  });
  bmd.speakers = bmd.speakers.map((s) => {
    const t = decodeText(s);
    const nt = visit({ text: t, kind: 'name', where });
    if (nt === undefined || nt === t) return s;
    changed = true;
    return encodeText(nt);
  });
  return changed ? buildBmd(bmd) : null;
}

function processAny(buf, name, visit, depth = 0) {
  if (depth > 4 || buf.length < 32) return null;
  if (isBmd(buf)) return processBmd(buf, name, visit);
  if (isBf(buf)) {
    const sec = bfMessage(buf);
    if (!sec || !isBmd(sec.data)) return null;
    const nm = processBmd(Buffer.from(sec.data), name, visit);
    return nm ? bfReplaceMessage(buf, nm) : null;
  }
  if (!hasMsgMagic(buf)) return null;
  const pak = parsePak(buf);
  if (!pak) return null;
  let changed = false;
  for (const e of pak.entries) {
    let nb = null;
    try { nb = processAny(Buffer.from(e.data), `${name}/${e.name}`, visit, depth + 1); } catch { nb = null; }
    if (nb) { e.origSize = e.data.length; e.data = nb; changed = true; }
  }
  return changed ? buildPak(pak) : null;
}

// Tira acentos e troca pontuação "bonita" por ASCII (as fontes desses jogos só têm ASCII).
function stripAccents(s) {
  return s
    .replace(/[‘’‚′]/g, "'").replace(/[“”„″«»]/g, '"')
    .replace(/[–—―]/g, '-').replace(/…/g, '...').replace(/ /g, ' ')
    .replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/Æ/g, 'AE').replace(/œ/g, 'oe').replace(/Œ/g, 'OE')
    .replace(/ø/g, 'o').replace(/Ø/g, 'O').replace(/ł/g, 'l').replace(/Ł/g, 'L')
    .replace(/[¡]/g, '!').replace(/[¿]/g, '?').replace(/º/g, 'o').replace(/ª/g, 'a')
    .normalize('NFD').replace(/[̀-ͯ]/g, '');
}

module.exports = {
  decodeText, encodeText, relocEncode, relocDecode,
  isBmd, parseBmd, buildBmd, isBf, bfMessage, bfReplaceMessage,
  parsePak, buildPak, processAny, stripAccents,
};
