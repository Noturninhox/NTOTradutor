'use strict';
// Teste do suporte NieR:Automata: CPK com DAT de texto (TMD + SMD), gravação como arquivo solto.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const nr = require('../src/core/formats/nier');
const { GameContext } = require('../src/core/context');
const nier = require('../src/core/engines/nier');

const { makeCpk } = require('./cpk_fixture');

function makeDat(files) {
  const n = files.length;
  const nameLen = Math.max(...files.map(([nm]) => nm.length)) + 1;
  const hdr = Buffer.alloc(32);
  const offsTab = 32, extTab = offsTab + n * 4, namesTab = extTab + n * 4, sizesTab = namesTab + 4 + n * nameLen;
  const end = sizesTab + n * 4;
  hdr.writeUInt32LE(0x00544144, 0); hdr.writeUInt32LE(n, 4); hdr.writeUInt32LE(offsTab, 8); hdr.writeUInt32LE(extTab, 12); hdr.writeUInt32LE(namesTab, 16); hdr.writeUInt32LE(sizesTab, 20);
  const tables = Buffer.alloc(end - 32);
  let pos = Math.ceil(end / 16) * 16;
  const blobs = [];
  files.forEach(([nm, data], i) => {
    tables.writeUInt32LE(pos, offsTab - 32 + i * 4);
    tables.write(path.extname(nm).slice(1), extTab - 32 + i * 4, 'latin1');
    tables.write(nm, namesTab - 32 + 4 + i * nameLen, 'latin1');
    tables.writeUInt32LE(data.length, sizesTab - 32 + i * 4);
    blobs.push(data);
    const pad = (16 - (data.length % 16)) % 16;
    if (pad) blobs.push(Buffer.alloc(pad));
    pos += data.length + pad;
  });
  tables.writeUInt32LE(nameLen, namesTab - 32);
  const head = Buffer.concat([hdr, tables]);
  return Buffer.concat([head, Buffer.alloc(Math.ceil(end / 16) * 16 - end), ...blobs]);
}

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-nier-'));
  const tmd = nr.buildTmd([{ id: 'MENU_ITEM_01', text: 'Recovery (S)' }, { id: 'MENU_ITEM_02', text: 'Restores a small amount of HP.' }]);
  const smd = nr.buildSmd([{ id: 'S0100_001', text: 'This cannot continue.' }, { id: 'S0100_002', text: 'Glory to mankind.' }]);
  assert.deepStrictEqual(nr.parseTmd(tmd).map(x => x.text), ['Recovery (S)', 'Restores a small amount of HP.']);
  assert.deepStrictEqual(nr.parseSmd(smd).map(x => x.id), ['S0100_001', 'S0100_002']);
  const dat = makeDat([['ui_item_us.tmd', tmd], ['dummy.bxm', Buffer.alloc(40, 5)]]);
  const sub = makeDat([['s0100_us.smd', smd]]);
  assert.deepStrictEqual(nr.parseDat(dat).entries.map(e => e.name), ['ui_item_us.tmd', 'dummy.bxm']);
  console.log('ok DAT/TMD/SMD');

  const game = path.join(tmp, 'NieRAutomata');
  fs.mkdirSync(path.join(game, 'data'), { recursive: true });
  fs.writeFileSync(path.join(game, 'NieRAutomata.exe'), 'MZ');
  fs.writeFileSync(path.join(game, 'data', 'data100.cpk'), makeCpk([
    ['txtmess/txt_item_us.dat', dat],
    ['subtitle/s0100_us.dat', sub],
    ['txtmess/txt_item.dat', makeDat([['ui_item.tmd', nr.buildTmd([{ id: 'A', text: '回復薬' }])]])],
  ]));
  const before = sha(path.join(game, 'data', 'data100.cpk'));
  const ctx = new GameContext(game);
  assert.ok(nier.detect(ctx).score >= 90);
  const ex = await nier.extract(ctx);
  const texts = ex.units.map(u => u.text);
  assert.deepStrictEqual(texts.sort(), ['Glory to mankind.', 'Recovery (S)', 'Restores a small amount of HP.', 'This cannot continue.'].sort());
  const r = await nier.apply(ctx, (k) => ({ 'Glory to mankind.': 'Glória à humanidade.', 'Recovery (S)': 'Recuperação (P)' })[k], {});
  assert.strictEqual(r.files, 2);
  assert.strictEqual(sha(path.join(game, 'data', 'data100.cpk')), before, 'CPK intacto');
  const loose = fs.readFileSync(path.join(game, 'data', 'txtmess', 'txt_item_us.dat'));
  const d = nr.parseDat(loose);
  assert.deepStrictEqual(nr.parseTmd(nr.datRead(loose, d.entries[0])).map(x => x.text), ['Recuperaçao (P)', 'Restores a small amount of HP.']);
  assert.ok(nr.datRead(loose, d.entries[1]).equals(Buffer.alloc(40, 5)));
  const ls = fs.readFileSync(path.join(game, 'data', 'subtitle', 's0100_us.dat'));
  assert.deepStrictEqual(nr.parseSmd(nr.datRead(ls, nr.parseDat(ls).entries[0])).map(x => x.text), ['This cannot continue.', 'Glória à humanidade.']);
  // extrair de novo ignora os arquivos que o app criou e mostra o original
  const ex2 = await nier.extract(new GameContext(game));
  assert.ok(ex2.units.some(u => u.text === 'Recovery (S)'));
  new GameContext(game).restore();
  assert.ok(!fs.existsSync(path.join(game, 'data', 'txtmess')) && !fs.existsSync(path.join(game, 'data', 'subtitle')), 'restauração apaga pastas criadas');
  console.log('ok motor NieR');
})().catch((e) => { console.error(e); process.exit(1); });
