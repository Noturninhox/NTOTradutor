'use strict';
// Falcom, motor de Kuro no Kiseki / Trails through Daybreak (e jogos seguintes com o mesmo motor):
//  - .dat (scena, script ED9): textos são empurrados com PUSH (opcode 00 04 + valor com os 2 bits
//    mais altos = 11 e o resto = posição da string no arquivo)
//  - .tbl ("#TBL"): tabelas com campos de 8 bytes que apontam para strings no fim do arquivo
// Na gravação as strings novas vão para o fim do arquivo e só os ponteiros mudam.
// Formatos conforme o KuroTools (Trails Research Group).

const isDat = (b) => b.length >= 24 && b.toString('latin1', 0, 4) === '#scp';
const isTbl = (b) => b.length >= 8 && b.toString('latin1', 0, 4) === '#TBL';
const isEncrypted = (b) => b.length >= 8 && /^[CDF]9BA$/.test(b.toString('latin1', 0, 4));

function strAt(b, o) { let e = b.indexOf(0, o); if (e < 0) e = b.length; return b.toString('utf8', o, e); }

// ---------- .dat ----------
function datRefs(b) {
  const refs = [];
  const varsPtr = b.readUInt32LE(12), vin = b.readUInt32LE(16), vout = b.readUInt32LE(20);
  const cand = [];
  // variáveis do script (cabeçalho)
  for (let i = 0; i < (vin + vout) * 2 && varsPtr + i * 4 + 4 <= b.length; i++) cand.push({ at: varsPtr + i * 4, header: true });
  // PUSH de 4 bytes no código
  for (let p = 0; p + 6 <= b.length; p++) if (b[p] === 0 && b[p + 1] === 4 && (b[p + 5] & 0xC0) === 0xC0) cand.push({ at: p + 2 });
  for (const c of cand) {
    const v = b.readUInt32LE(c.at);
    if ((v >>> 30) !== 3) continue;
    const o = v & 0x3FFFFFFF;
    if (o >= 24 && o < b.length) c.off = o;
  }
  // o bloco de strings fica no fim do arquivo: a maior "cauda" sem bytes de controle
  let blob = b.length;
  while (blob > 24) {
    const x = b[blob - 1];
    if (x !== 0 && x < 0x20 && x !== 0x0A && x !== 0x0D && x !== 0x09) break;
    blob--;
  }
  // o bloco começa na primeira string apontada (bytes de código podem parecer texto)
  const firstStr = Math.min(...cand.filter(c => c.off !== undefined && c.off >= blob).map(c => c.off));
  if (Number.isFinite(firstStr)) blob = firstStr;
  for (const c of cand) {
    if (c.off === undefined || c.off < blob || c.at >= blob) continue;
    if (c.off !== blob && b[c.off - 1] !== 0) continue; // precisa ser começo de string
    refs.push({ at: c.at, off: c.off, text: strAt(b, c.off), kind: 'dat' });
  }
  return refs;
}

// ---------- .tbl ----------
function tblRefs(b) {
  const count = b.readUInt32LE(4);
  const heads = [];
  let p = 8;
  for (let i = 0; i < count && p + 80 <= b.length; i++, p += 80) {
    const z = b.indexOf(0, p);
    heads.push({ name: b.toString('utf8', p, Math.min(z < 0 ? p + 64 : z, p + 64)), start: b.readUInt32LE(p + 68), len: b.readUInt32LE(p + 72), count: b.readUInt32LE(p + 76) });
  }
  let dataEnd = p;
  for (const h of heads) dataEnd = Math.max(dataEnd, h.start + h.len * h.count);
  // começos de strings no bloco final
  const starts = new Set();
  for (let o = dataEnd; o < b.length;) {
    starts.add(o);
    let e = b.indexOf(0, o); if (e < 0) break;
    o = e + 1;
  }
  const refs = [];
  for (const h of heads) {
    for (let r = 0; r < h.count; r++) {
      const base = h.start + r * h.len;
      for (let f = 0; f + 8 <= h.len; f += 4) {
        const at = base + f;
        if (b.readUInt32LE(at + 4) !== 0) continue;
        const v = b.readUInt32LE(at);
        if (v >= dataEnd && starts.has(v)) { refs.push({ at, off: v, text: strAt(b, v), kind: 'tbl', table: h.name }); f += 4; }
      }
    }
  }
  return refs;
}

function refsOf(b) { return isDat(b) ? datRefs(b) : isTbl(b) ? tblRefs(b) : []; }

function replace(b, map) {
  const refs = refsOf(b);
  const out = Buffer.from(b);
  const extra = [];
  let size = b.length + ((8 - (b.length % 8)) % 8);
  const cache = new Map();
  let changed = false;
  for (const r of refs) {
    const nt = map(r.text, r);
    if (nt === undefined || nt === r.text) continue;
    let at = cache.get(nt);
    if (at === undefined) { const bytes = Buffer.from(nt + '\0', 'utf8'); at = size; size += bytes.length; extra.push(bytes); cache.set(nt, at); }
    if (r.kind === 'dat') {
      if (at > 0x3FFFFFFF) throw new Error('Arquivo grande demais');
      out.writeUInt32LE((0xC0000000 | at) >>> 0, r.at);
    } else { out.writeUInt32LE(at, r.at); out.writeUInt32LE(0, r.at + 4); }
    changed = true;
  }
  if (!changed) return null;
  return Buffer.concat([out, Buffer.alloc((8 - (b.length % 8)) % 8), ...extra]);
}

module.exports = { isDat, isTbl, isEncrypted, datRefs, tblRefs, refsOf, replace };
