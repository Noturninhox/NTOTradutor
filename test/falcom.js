'use strict';
// Teste do suporte Falcom (motor Kuro): .dat (#scp) com PUSH de strings e .tbl (#TBL) com ponteiros.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const fc = require('../src/core/formats/falcom');
const { GameContext } = require('../src/core/context');
const falcom = require('../src/core/engines/falcom');

function makeDat(strings) {
  // cabeçalho (24) + 1 função (20 bytes) + código + bloco de strings
  const head = Buffer.alloc(24);
  head.write('#scp', 'latin1'); head.writeUInt32LE(24, 4); head.writeUInt32LE(1, 8);
  const fn = Buffer.alloc(20);
  const codeAt = 24 + 20 + 8; // 8 bytes de variáveis do script
  head.writeUInt32LE(44, 12); head.writeUInt32LE(1, 16); head.writeUInt32LE(0, 20);
  fn.writeUInt32LE(codeAt, 0);
  const vars = Buffer.alloc(8);
  // código: para cada string, PUSH (00 04 valor) + chamada fictícia (0x23 0x05 0x01) + POP (01 04)
  const code = [];
  const pushes = [];
  strings.forEach((s, i) => {
    pushes.push(code.length + 2);
    code.push(0x00, 0x04, 0, 0, 0, 0, 0x00, 0x04, 0x05, 0x00, 0x00, 0x40, 0x23, 0x05, 0x01, i & 0xFF, 0x01, 0x04);
  });
  code.push(0x0D); // RETURN
  const codeBuf = Buffer.from(code);
  const strBlobAt = codeAt + codeBuf.length;
  const offs = []; let o = strBlobAt;
  const blob = Buffer.concat(strings.map(s => { offs.push(o); const b = Buffer.from(s + '\0', 'utf8'); o += b.length; return b; }));
  pushes.forEach((p, i) => codeBuf.writeUInt32LE((0xC0000000 | offs[i]) >>> 0, p));
  vars.writeUInt32LE((0xC0000000 | offs[0]) >>> 0, 0); vars.writeUInt32LE(0x40000001, 4);
  return Buffer.concat([head, fn, vars, codeBuf, blob]);
}

function makeTbl(rows) {
  // 1 tabela "ItemTableData": entrada de 24 bytes = id u32, pad u32, nome u64, descrição u64
  const head = Buffer.alloc(8 + 80);
  head.write('#TBL', 'latin1'); head.writeUInt32LE(1, 4);
  head.write('ItemTableData', 8, 'utf8');
  const start = head.length;
  head.writeUInt32LE(start, 8 + 68); head.writeUInt32LE(24, 8 + 72); head.writeUInt32LE(rows.length, 8 + 76);
  const ent = Buffer.alloc(24 * rows.length);
  let o = start + ent.length;
  const strs = [];
  rows.forEach(([id, name, desc], i) => {
    ent.writeUInt32LE(id, i * 24);
    ent.writeBigUInt64LE(BigInt(o), i * 24 + 8); strs.push(Buffer.from(name + '\0')); o += strs[strs.length - 1].length;
    ent.writeBigUInt64LE(BigInt(o), i * 24 + 16); strs.push(Buffer.from(desc + '\0')); o += strs[strs.length - 1].length;
  });
  return Buffer.concat([head, ent, ...strs]);
}

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-falcom-'));
  const dat = makeDat(['#E_0#M_0Hey, Van! Got a minute?', 'chr001', 'I need your help with something.#K', 'EV_01_00']);
  assert.deepStrictEqual(fc.datRefs(dat).map(r => r.text), ['#E_0#M_0Hey, Van! Got a minute?', '#E_0#M_0Hey, Van! Got a minute?', 'chr001', 'I need your help with something.#K', 'EV_01_00'].sort((a, b) => 0));
  const tbl = makeTbl([[1, 'Tear Balm', 'Restores 1000 HP.'], [2, 'Teara Balm', 'Restores 3000 HP.']]);
  assert.deepStrictEqual(fc.tblRefs(tbl).map(r => r.text), ['Tear Balm', 'Restores 1000 HP.', 'Teara Balm', 'Restores 3000 HP.']);
  console.log('ok leitura .dat/.tbl');

  const game = path.join(tmp, 'Daybreak');
  fs.mkdirSync(path.join(game, 'script_en', 'scena'), { recursive: true });
  fs.mkdirSync(path.join(game, 'table_en'), { recursive: true });
  fs.mkdirSync(path.join(game, 'table_ja'), { recursive: true });
  fs.writeFileSync(path.join(game, 'script_en', 'scena', 'a0000.dat'), dat);
  fs.writeFileSync(path.join(game, 'table_en', 't_item.tbl'), tbl);
  fs.writeFileSync(path.join(game, 'table_ja', 't_item.tbl'), makeTbl([[1, 'ティアバーム', '日本語']]));
  const before = { dat: sha(path.join(game, 'script_en', 'scena', 'a0000.dat')), tbl: sha(path.join(game, 'table_en', 't_item.tbl')) };

  const ctx = new GameContext(game);
  assert.ok(falcom.detect(ctx).score >= 90);
  const ex = await falcom.extract(ctx);
  const texts = ex.units.map(u => u.text);
  assert.ok(texts.includes('#E_0#M_0Hey, Van! Got a minute?') && texts.includes('Restores 3000 HP.') && texts.includes('Tear Balm'));
  assert.ok(!texts.includes('chr001') && !texts.includes('EV_01_00') && !texts.includes('ティアバーム'));
  const tr = { '#E_0#M_0Hey, Van! Got a minute?': '#E_0#M_0Ei, Van! Tem um minuto?', 'Tear Balm': 'Bálsamo de Lágrima', 'Restores 3000 HP.': 'Recupera 3000 PV.' };
  const r = await falcom.apply(ctx, (k) => tr[k], {});
  assert.strictEqual(r.files, 2);
  const nd = fs.readFileSync(path.join(game, 'script_en', 'scena', 'a0000.dat'));
  const refs = fc.datRefs(nd).map(x => x.text);
  assert.strictEqual(refs.filter(t => t === '#E_0#M_0Ei, Van! Tem um minuto?').length, 2, 'PUSH e variável apontam para a tradução');
  assert.ok(refs.includes('chr001') && refs.includes('I need your help with something.#K'));
  assert.deepStrictEqual(fc.tblRefs(fs.readFileSync(path.join(game, 'table_en', 't_item.tbl'))).map(x => x.text), ['Balsamo de Lagrima', 'Restores 1000 HP.', 'Teara Balm', 'Recupera 3000 PV.']);
  // regravar parte do original
  await falcom.apply(new GameContext(game), (k) => (k === 'Teara Balm' ? 'Bálsamo Maior' : undefined), {});
  assert.deepStrictEqual(fc.tblRefs(fs.readFileSync(path.join(game, 'table_en', 't_item.tbl'))).map(x => x.text), ['Tear Balm', 'Restores 1000 HP.', 'Balsamo Maior', 'Restores 3000 HP.']);
  new GameContext(game).restore();
  assert.strictEqual(sha(path.join(game, 'script_en', 'scena', 'a0000.dat')), before.dat);
  assert.strictEqual(sha(path.join(game, 'table_en', 't_item.tbl')), before.tbl);
  console.log('ok motor Falcom');
})().catch((e) => { console.error(e); process.exit(1); });
