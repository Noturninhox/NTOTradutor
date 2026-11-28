'use strict';
// Teste de ponta a ponta do suporte Ryu Ga Gotoku/Yakuza: PAR com pastas, ARMP (Dragon Engine com
// subtabela e indexador; Old Engine big-endian), SLLZ padrão e zlib, gravação por anexo e restauração.
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const assert = require('assert');
const yk = require('../src/core/formats/yakuza');
const { GameContext } = require('../src/core/context');
const yakuza = require('../src/core/engines/yakuza');

// ---- SLLZ (compressores simples só para teste) ----
function sllzStandard(data) {
  const out = [];
  let flagPos = -1, bit = 0;
  const flag = (v) => { if (bit === 0) { flagPos = out.length; out.push(0); bit = 8; } if (v) out[flagPos] |= 1 << (bit - 1); bit--; };
  // o descompressor relê o byte de flags logo depois do 8º bit, antes dos dados daquele token
  const tokens = [];
  for (let i = 0; i < data.length;) {
    let best = 0, dist = 0;
    for (let d = 1; d <= Math.min(4096, i); d++) {
      let n = 0; while (n < 18 && i + n < data.length && data[i + n - d] === data[i + n]) n++;
      if (n > best) { best = n; dist = d; }
    }
    if (best >= 3) { tokens.push([1, best, dist]); i += best; } else { tokens.push([0, data[i]]); i++; }
  }
  // reproduz a ordem exata do leitor: flags vêm em grupos de 8 e o próximo grupo é lido antes do 8º token
  const res = [];
  let fpos = res.length; res.push(0); let bits = 8;
  for (const t of tokens) {
    if (t[0]) res[fpos] |= 1 << (bits - 1);
    bits--;
    if (bits === 0) { fpos = res.length; res.push(0); bits = 8; }
    if (t[0]) { const d = t[2] - 1; res.push(((d & 0xF) << 4) | (t[1] - 3), d >> 4); } else res.push(t[1]);
  }
  void out; void flag;
  const body = Buffer.from(res);
  const h = Buffer.alloc(16); h.write('SLLZ', 'latin1'); h[4] = 0; h[5] = 1; h.writeUInt16LE(16, 6); h.writeUInt32LE(data.length, 8); h.writeUInt32LE(16 + body.length, 12);
  return Buffer.concat([h, body]);
}

function sllzZlib(data) {
  const parts = [];
  for (let i = 0; i < data.length; i += 0x10000) {
    const chunk = data.subarray(i, i + 0x10000);
    const z = zlib.deflateSync(chunk);
    const hdr = Buffer.alloc(5);
    const csz = z.length + 5;
    hdr[0] = (csz >> 16) & 0x7F; hdr[1] = (csz >> 8) & 0xFF; hdr[2] = csz & 0xFF;
    hdr[3] = ((chunk.length - 1) >> 8) & 0xFF; hdr[4] = (chunk.length - 1) & 0xFF;
    parts.push(hdr, z);
  }
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(16); h.write('SLLZ', 'latin1'); h[4] = 0; h[5] = 2; h.writeUInt16LE(16, 6); h.writeUInt32LE(data.length, 8); h.writeUInt32LE(16 + body.length, 12);
  return Buffer.concat([h, body]);
}

// ---- ARMP Dragon Engine v1 mínimo: tabela principal com textos + subtabela + indexador ----
function armpDE(mainTexts, subTexts, idxTexts) {
  const chunks = []; let pos = 0;
  const put = (b) => { const at = pos; chunks.push(b); pos += b.length; return at; };
  const align = () => { const p = (16 - (pos % 16)) % 16; if (p) put(Buffer.alloc(p)); };
  const hdr = Buffer.alloc(0x20); hdr.write('armp', 'latin1'); hdr.writeUInt16LE(12, 8); hdr.writeUInt16LE(1, 10);
  put(hdr);
  const tbl = (texts, recs, fields) => { const t = Buffer.alloc(80); t.writeInt32LE(recs, 0); t.writeInt32LE(fields, 4); t.writeInt32LE(texts.length, 8); return t; };
  const strings = (texts) => {
    const offs = texts.map(s => put(Buffer.from(s + '\0', 'utf8')));
    align();
    const arr = Buffer.alloc(texts.length * 4); offs.forEach((o, i) => arr.writeUInt32LE(o, i * 4));
    return put(arr);
  };
  // subtabela
  align(); const sub = tbl(subTexts, 1, 0); const subAt = put(sub);
  sub.writeInt32LE(strings(subTexts), 36);
  align(); const idx = tbl(idxTexts, 0, 0); const idxAt = put(idx);
  idx.writeInt32LE(strings(idxTexts), 36);
  // principal: 2 registros, 2 colunas (0 = string, 1 = tabela)
  align(); const main = tbl(mainTexts, 2, 2); const mainAt = put(main);
  main.writeInt32LE(strings(mainTexts), 36);
  main.writeInt32LE(idxAt, 60);
  const member = put(Buffer.from([0x0C, 0x0D])); align();
  const col1 = Buffer.alloc(16); col1.writeBigInt64LE(BigInt(subAt), 0); col1.writeBigInt64LE(0n, 8); const col1At = put(col1);
  const col0 = Buffer.from([0, 0, 0, 0, 1, 0, 0, 0]); const col0At = put(col0);
  const values = Buffer.alloc(8); values.writeInt32LE(col0At, 0); values.writeInt32LE(col1At, 4); const valuesAt = put(values);
  main.writeInt32LE(member, 72); main.writeInt32LE(valuesAt, 28);
  hdr.writeInt32LE(mainAt, 0x10);
  return Buffer.concat(chunks);
}

function armpOE(texts) {
  const h = Buffer.alloc(0x10); h.write('armp', 'latin1'); h.writeInt32LE(258, 4); h.writeInt16BE(2, 8); h.writeInt16BE(0, 10);
  const t = Buffer.alloc(0x40);
  let pos = 0x50;
  const strs = texts.map(s => Buffer.from(s + '\0', 'utf8'));
  const offs = []; for (const s of strs) { offs.push(pos); pos += s.length; }
  pos += (4 - (pos % 4)) % 4;
  const arr = Buffer.alloc(texts.length * 4); offs.forEach((o, i) => arr.writeUInt32BE(o, i * 4));
  t.writeInt32BE(texts.length, 0); t.writeUInt32BE(pos, 40); t.writeInt32BE(texts.length, 44);
  const body = Buffer.concat([h, t, ...strs]);
  const out = Buffer.concat([body, Buffer.alloc(pos - body.length), arr]);
  out.writeUInt32BE(out.length, 0x0C);
  return out;
}

// ---- PARC ----
function makePar(tree, { le = false } = {}) {
  // tree: { files: [[name, data, compressedData?]], dirs: { name: tree } }
  const folders = [], files = [];
  const add = (node, name) => {
    const me = folders.length; folders.push({ name, node });
    return me;
  };
  // BFS como no formato: filhos de uma pasta são consecutivos
  add(tree, '.');
  const queue = [0];
  while (queue.length) {
    const i = queue.shift();
    const f = folders[i];
    const kids = Object.entries(f.node.dirs || {});
    f.firstFolder = folders.length; f.folderCount = kids.length;
    for (const [n, sub] of kids) queue.push(add(sub, n));
  }
  for (const f of folders) {
    f.firstFile = files.length; f.fileCount = (f.node.files || []).length;
    for (const x of f.node.files || []) files.push(x);
  }
  const w32 = (b, o, v) => (le ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  const namesLen = (folders.length + files.length) * 0x40;
  const folderInfoAt = 0x20 + namesLen;
  const fileInfoAt = folderInfoAt + folders.length * 0x20;
  let cursor = Math.ceil((fileInfoAt + files.length * 0x20) / 0x800) * 0x800;
  const head = Buffer.alloc(cursor);
  head.write('PARC', 'latin1'); head[4] = 2; head[5] = le ? 0 : 1; w32(head, 8, 0x00020001);
  w32(head, 0x10, folders.length); w32(head, 0x14, folderInfoAt); w32(head, 0x18, files.length); w32(head, 0x1C, fileInfoAt);
  folders.forEach((f, i) => head.write(f.name, 0x20 + i * 0x40, 'latin1'));
  files.forEach(([n], i) => head.write(n, 0x20 + (folders.length + i) * 0x40, 'latin1'));
  folders.forEach((f, i) => { const o = folderInfoAt + i * 0x20; w32(head, o, f.folderCount); w32(head, o + 4, f.firstFolder); w32(head, o + 8, f.fileCount); w32(head, o + 12, f.firstFile); });
  const blobs = [];
  files.forEach(([, data, comp], i) => {
    const stored = comp || data;
    const o = fileInfoAt + i * 0x20;
    w32(head, o, comp ? 0x80000000 : 0); w32(head, o + 4, data.length); w32(head, o + 8, stored.length); w32(head, o + 12, cursor);
    blobs.push(stored, Buffer.alloc(Math.ceil(stored.length / 0x800) * 0x800 - stored.length));
    cursor += Math.ceil(stored.length / 0x800) * 0x800;
  });
  return Buffer.concat([head, ...blobs]);
}

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

function testFormats() {
  const data = Buffer.from('Kiryu-chan! '.repeat(200) + crypto.randomBytes(500).toString('base64'));
  assert.ok(yk.sllzDecompress(sllzStandard(data)).equals(data), 'SLLZ padrão');
  assert.ok(yk.sllzDecompress(sllzZlib(Buffer.concat([data, data, data, data, data, data, data, data, data, data, data, data]))).length === data.length * 12, 'SLLZ zlib');
  const de = armpDE(['Stamina Royale', 'Restores 50% of health.'], ['Substory: The Prying Professor'], ['Main']);
  const s = yk.armpStrings(de).strings.map(x => x.text);
  assert.deepStrictEqual(s.sort(), ['Main', 'Restores 50% of health.', 'Stamina Royale', 'Substory: The Prying Professor'].sort());
  const nde = yk.armpReplace(de, t => (t === 'Stamina Royale' ? 'Stamina Real' : t === 'Substory: The Prying Professor' ? 'Subhistória: O Professor' : undefined));
  const s2 = yk.armpStrings(nde).strings.map(x => x.text);
  assert.ok(s2.includes('Stamina Real') && s2.includes('Subhistória: O Professor') && s2.includes('Restores 50% of health.'));
  assert.ok(nde.subarray(0, de.length).subarray(0, 0x10).equals(de.subarray(0, 0x10)), 'cabeçalho preservado');
  const oe = armpOE(['Tonkatsu', 'A pork cutlet. Restores health.']);
  const noe = yk.armpReplace(oe, t => (t === 'Tonkatsu' ? 'Tonkatsu (porco)' : undefined));
  assert.deepStrictEqual(yk.armpStrings(noe).strings.map(x => x.text), ['Tonkatsu (porco)', 'A pork cutlet. Restores health.']);
  assert.strictEqual(noe.readUInt32BE(0x0C), noe.length, 'tamanho OE');
}

async function testEngine(tmp) {
  const game = path.join(tmp, 'YakuzaKiwami2');
  fs.mkdirSync(path.join(game, 'data'), { recursive: true });
  fs.writeFileSync(path.join(game, 'YakuzaKiwami2.exe'), 'MZ');
  const enItem = armpDE(['Stamina Royale', 'Restores 50% of health.', 'item_stamina_01'], ['Substory: The Prying Professor'], ['Main']);
  const enTalk = armpDE(['Kiryu-chan! Long time no see.', 'Where are you going?'], ['Majima'], ['talk']);
  const jaItem = armpDE(['スタミナンロイヤル'], ['日本語'], ['jp']);
  fs.writeFileSync(path.join(game, 'data', 'db.par'), makePar({
    dirs: {
      en: { files: [['item.bin', enItem, sllzZlib(enItem)], ['talk.bin', enTalk, sllzStandard(enTalk)], ['model.bin', Buffer.alloc(200, 3)]] },
      ja: { files: [['item.bin', jaItem]] },
    },
  }));
  fs.writeFileSync(path.join(game, 'data', 'chara.par'), makePar({ files: [['x.bin', Buffer.alloc(100, 1)]] }));
  fs.mkdirSync(path.join(game, 'data', 'db', 'e'), { recursive: true });
  fs.writeFileSync(path.join(game, 'data', 'db', 'e', 'caption.bin'), armpOE(['Press any button', 'kiryu']));
  fs.copyFileSync(path.join(game, 'data', 'db.par'), path.join(tmp, 'original.par'));
  const before = sha(path.join(game, 'data', 'db.par'));
  const beforeChara = sha(path.join(game, 'data', 'chara.par'));
  const beforeLoose = sha(path.join(game, 'data', 'db', 'e', 'caption.bin'));

  const ctx = new GameContext(game);
  const det = yakuza.detect(ctx);
  assert.ok(det && det.score >= 90, 'detecta Yakuza');
  const ex = await yakuza.extract(ctx);
  const texts = ex.units.map(u => u.text);
  for (const t of ['Stamina Royale', 'Restores 50% of health.', 'Substory: The Prying Professor', 'Kiryu-chan! Long time no see.', 'Majima', 'Press any button']) assert.ok(texts.includes(t), 'extraiu ' + t);
  for (const t of ['item_stamina_01', 'kiryu', 'スタミナンロイヤル']) assert.ok(!texts.includes(t), 'ignorou ' + t);

  const tr = {
    'Stamina Royale': 'Stamina Real', 'Substory: The Prying Professor': 'Subhistória: O Professor Curioso',
    'Kiryu-chan! Long time no see.': 'Kiryu-chan! Quanto tempo… não é?', 'Press any button': 'Aperte qualquer botão',
  };
  const r = await yakuza.apply(ctx, (k) => tr[k], {});
  assert.ok(r.translated >= 4 && r.files === 2, JSON.stringify(r));
  assert.strictEqual(sha(path.join(game, 'data', 'chara.par')), beforeChara);
  fs.copyFileSync(path.join(game, 'data', 'db.par'), path.join(tmp, 'patched.par'));

  const par = new yk.ParFile(path.join(game, 'data', 'db.par'));
  const get = (p) => par.read(par.entries.find(e => e.path === p));
  const item = yk.armpStrings(get('en/item.bin')).strings.map(x => x.text);
  assert.ok(item.includes('Stamina Real') && item.includes('Subhistoria: O Professor Curioso') && item.includes('item_stamina_01'));
  const talk = yk.armpStrings(get('en/talk.bin')).strings.map(x => x.text);
  assert.ok(talk.includes('Kiryu-chan! Quanto tempo... nao e?') && talk.includes('Where are you going?'));
  assert.ok(get('en/model.bin').equals(Buffer.alloc(200, 3)));
  assert.deepStrictEqual(yk.armpStrings(get('ja/item.bin')).strings.map(x => x.text).sort(), ['jp', 'スタミナンロイヤル', '日本語'].sort());
  par.close();
  const loose = yk.armpStrings(fs.readFileSync(path.join(game, 'data', 'db', 'e', 'caption.bin'))).strings.map(x => x.text);
  assert.deepStrictEqual(loose, ['Aperte qualquer botao', 'kiryu']);

  // de novo, com outra tradução
  await yakuza.apply(new GameContext(game), (k) => (k === 'Majima' ? 'Majima-san' : undefined), {});
  const par2 = new yk.ParFile(path.join(game, 'data', 'db.par'));
  const t2 = yk.armpStrings(par2.read(par2.entries.find(e => e.path === 'en/talk.bin'))).strings.map(x => x.text);
  assert.ok(t2.includes('Majima-san') && t2.includes('Kiryu-chan! Long time no see.'));
  par2.close();

  new GameContext(game).restore();
  assert.strictEqual(sha(path.join(game, 'data', 'db.par')), before, 'restaura .par byte a byte');
  assert.strictEqual(sha(path.join(game, 'data', 'db', 'e', 'caption.bin')), beforeLoose, 'restaura arquivo solto');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-yakuza-'));
  testFormats(); console.log('ok SLLZ/ARMP');
  await testEngine(tmp); console.log('ok motor Yakuza (PAR)');
  console.log('ARQUIVOS:', tmp);
})().catch((e) => { console.error(e); process.exit(1); });
