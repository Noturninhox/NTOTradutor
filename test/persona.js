'use strict';
// Teste de ponta a ponta do suporte Atlus/Persona: monta um jogo falso com .cpk (TOC criptografada,
// arquivo com CRILAYLA, BF com BMD embutido, PAK com BMD), extrai, traduz, grava, confere e restaura.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const assert = require('assert');
const atlus = require('../src/core/formats/atlus');
const { CpkFile, decompressLayla } = require('../src/core/formats/cpk');
const { GameContext } = require('../src/core/context');
const persona = require('../src/core/engines/persona');

// ---------- construtores de teste ----------
const T = (s) => atlus.encodeText(s);

function makeBmd({ be = false } = {}) {
  return atlus.buildBmd({
    hdr: { userId: 0, extSize: 0, reserved: 0, version: 2, magic: be ? '1GSM' : 'MSG1', be, v0: false, speakerArray: true },
    dialogs: [
      { kind: 0, name: 'MSG_001', speakerId: 0, pages: [T('[F:F1 41]Hello there,\ntraveler.[F:F1 21]'), T('Where are you going?[F:F1 21]')] },
      { kind: 0, name: 'MSG_002', speakerId: 1, pages: [T('I am the [F:F2 05 FF FF]Velvet Room[F:F2 05 01 01] attendant.[F:F1 21]')] },
      { kind: 1, name: 'SEL_001', ext: 0, pattern: 0, res: 0, pages: [T('Yes'), T('No way'), T('Maybe later')] },
      { kind: 0, name: 'MSG_003', speakerId: 0xFFFF, pages: [T('[C:8140]...[F:F1 21]')] },
    ],
    speakers: [T('Igor'), T('Margaret')],
  });
}

function makeBf(bmd) {
  // cabeçalho FLW0 + 5 seções: labels(0), labels(1), código(2), mensagem(3), strings(4)
  const code = Buffer.alloc(16, 0xAB), labels = Buffer.alloc(32, 0x11), jl = Buffer.alloc(0), strs = Buffer.from('teste\0\0\0');
  const secs = [[0, 32, 1, labels], [1, 32, 0, jl], [2, 4, 4, code], [3, 1, bmd.length, bmd], [4, 1, strs.length, strs]];
  const hdr = Buffer.alloc(0x20 + secs.length * 16);
  hdr[0] = 0; hdr.write('FLW0', 8, 'latin1'); hdr.writeInt32LE(secs.length, 0x10);
  let at = hdr.length;
  secs.forEach(([t, es, c, d], i) => {
    const h = 0x20 + i * 16;
    hdr.writeInt32LE(t, h); hdr.writeInt32LE(es, h + 4); hdr.writeInt32LE(c, h + 8); hdr.writeInt32LE(at, h + 12);
    at += d.length;
  });
  const out = Buffer.concat([hdr, ...secs.map(s => s[3])]);
  out.writeInt32LE(out.length, 4);
  return out;
}

function makePak(entries) {
  const parts = [Buffer.alloc(4)];
  parts[0].writeInt32LE(entries.length);
  for (const [name, data] of entries) {
    const n = Buffer.alloc(0x20); n.write(name, 'latin1');
    const pad = (0x20 - (data.length % 0x20)) % 0x20;
    const d = Buffer.concat([data, Buffer.alloc(pad)]);
    const s = Buffer.alloc(4); s.writeInt32LE(d.length);
    parts.push(n, s, d);
  }
  return Buffer.concat(parts);
}

const { compressLayla, makeCpk } = require('./cpk_fixture');

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

// ---------- testes ----------
function testTextAndReloc() {
  const s = '[F:F1 41]Olá [[] mundo\n[C:8140]fim[F:F2 05 FF FF]';
  assert.strictEqual(atlus.decodeText(atlus.encodeText(s)), s.replace('á', '?'));
  const locs = [36, 44, 52, 56, 60, 64, 68, 300, 1200, 1204, 1208, 40000];
  assert.deepStrictEqual(atlus.relocDecode(atlus.relocEncode(locs, 32), 32), locs);
  assert.strictEqual(atlus.stripAccents('Ação, coração — “ótimo”… à vista; São Paulo'), 'Acao, coracao - "otimo"... a vista; Sao Paulo');
}

function testBmdRoundTrip(tmp) {
  for (const be of [false, true]) {
    const b = makeBmd({ be });
    const p = atlus.parseBmd(b);
    assert.strictEqual(p.dialogs.length, 4);
    assert.strictEqual(atlus.decodeText(p.dialogs[0].pages[1]), 'Where are you going?[F:F1 21]');
    assert.strictEqual(atlus.decodeText(p.dialogs[2].pages[2]), 'Maybe later');
    assert.strictEqual(atlus.decodeText(p.speakers[1]), 'Margaret');
    assert.ok(atlus.buildBmd(p).equals(b), 'rebuild idêntico ' + (be ? 'BE' : 'LE'));
    // os ponteiros listados na tabela de realocação são exatamente os campos de endereço
    const r32 = (o) => (be ? b.readInt32BE(o) : b.readInt32LE(o));
    const locs = atlus.relocDecode(b.subarray(r32(16), r32(16) + r32(20)), 32);
    for (const l of locs) { const v = r32(l); assert.ok(v >= 0 && v + 32 < b.length, 'ponteiro válido em ' + l); }
  }
  fs.writeFileSync(path.join(tmp, 'sample.bmd'), makeBmd());
}

function testLayla() {
  const data = Buffer.from(('The quick brown fox jumps over the lazy dog. ').repeat(80) + crypto.randomBytes(300).toString('hex'));
  const c = compressLayla(data);
  assert.ok(c.length < data.length);
  assert.ok(decompressLayla(c).equals(data), 'CRILAYLA');
}

async function testEngine(tmp) {
  const game = path.join(tmp, 'P5R');
  fs.mkdirSync(path.join(game, 'CPK'), { recursive: true });
  fs.writeFileSync(path.join(game, 'P5R.exe'), 'MZ');
  const bmd = makeBmd();
  const other = atlus.buildBmd({ ...atlus.parseBmd(makeBmd()), dialogs: [{ kind: 0, name: 'X', speakerId: 0, pages: [T('Take your time.[F:F1 21]')] }], speakers: [] });
  const pak = makePak([['model.gmd', Buffer.alloc(100, 7)], ['msg.bmd', other], ['tex.tmx', Buffer.alloc(64, 1)]]);
  const big = Buffer.concat([bmd, Buffer.alloc(0x200)]); // BMD com sobra, comprimido
  fs.writeFileSync(path.join(game, 'CPK', 'EN.CPK'), makeCpk([
    ['event/e001.bmd', big, true],
    ['field/f001.bf', makeBf(bmd)],
    ['init/msg.pak', pak],
    ['model/c001.gmd', Buffer.alloc(3000, 9)],
  ]));
  const jpBmd = atlus.buildBmd({ ...atlus.parseBmd(makeBmd()), dialogs: [{ kind: 0, name: 'J', speakerId: 0, pages: [T('Japanese only text')] }], speakers: [] });
  fs.writeFileSync(path.join(game, 'CPK', 'JP.CPK'), makeCpk([['event/e001.bmd', jpBmd]], { encrypt: false }));
  fs.copyFileSync(path.join(game, 'CPK', 'EN.CPK'), path.join(tmp, 'original.cpk'));
  const before = { en: sha(path.join(game, 'CPK', 'EN.CPK')), jp: sha(path.join(game, 'CPK', 'JP.CPK')) };

  const ctx = new GameContext(game);
  const det = persona.detect(ctx);
  assert.ok(det && det.score >= 90, 'detecta Persona');
  const ex = await persona.extract(ctx, {});
  const texts = ex.units.map(u => u.text);
  assert.ok(texts.includes('[F:F1 41]Hello there,\ntraveler.[F:F1 21]'));
  assert.ok(texts.includes('No way'));
  assert.ok(texts.includes('Igor'));
  assert.ok(texts.includes('Take your time.[F:F1 21]'), 'texto dentro do PAK');
  assert.ok(!texts.includes('Japanese only text'), 'ignora pacote JP quando há EN');
  assert.ok(!texts.some(t => t.startsWith('[C:8140]')), 'sem letras = fora');

  const tr = {
    '[F:F1 41]Hello there,\ntraveler.[F:F1 21]': '[F:F1 41]Olá,\nviajante! Ação à vista.[F:F1 21]',
    'Where are you going?[F:F1 21]': 'Aonde você vai?[F:F1 21]',
    'No way': 'De jeito nenhum',
    'Igor': 'Igor Ç',
    'Take your time.[F:F1 21]': 'Não tenha pressa.[F:F1 21]',
  };
  const r = await persona.apply(ctx, (k) => tr[k], {});
  assert.ok(r.translated >= 5 && r.files === 1, JSON.stringify(r));
  assert.strictEqual(sha(path.join(game, 'CPK', 'JP.CPK')), before.jp);

  // lê o CPK alterado como o jogo leria (sem o backup)
  const cpk = new CpkFile(path.join(game, 'CPK', 'EN.CPK'));
  const get = (p) => cpk.read(cpk.entries.find(e => e.path === p));
  const ev = atlus.parseBmd(get('event/e001.bmd'));
  assert.strictEqual(atlus.decodeText(ev.dialogs[0].pages[0]), '[F:F1 41]Ola,\nviajante! Acao a vista.[F:F1 21]');
  assert.strictEqual(atlus.decodeText(ev.dialogs[0].pages[1]), 'Aonde voce vai?[F:F1 21]');
  assert.strictEqual(atlus.decodeText(ev.dialogs[2].pages[1]), 'De jeito nenhum');
  assert.strictEqual(atlus.decodeText(ev.speakers[0]), 'Igor C');
  assert.strictEqual(atlus.decodeText(ev.dialogs[1].pages[0]), 'I am the [F:F2 05 FF FF]Velvet Room[F:F2 05 01 01] attendant.[F:F1 21]', 'sem tradução fica igual');
  const bf = get('field/f001.bf');
  assert.strictEqual(bf.readInt32LE(4), bf.length, 'FileSize do BF');
  const sec = atlus.bfMessage(bf);
  assert.strictEqual(atlus.decodeText(atlus.parseBmd(Buffer.from(sec.data)).dialogs[0].pages[1]), 'Aonde voce vai?[F:F1 21]');
  assert.strictEqual(bf.subarray(bf.length - 8).toString('latin1'), 'teste\0\0\0', 'seção depois da mensagem preservada');
  const pk = atlus.parsePak(get('init/msg.pak'));
  assert.deepStrictEqual(pk.entries.map(e => e.name), ['model.gmd', 'msg.bmd', 'tex.tmx']);
  assert.strictEqual(atlus.decodeText(atlus.parseBmd(Buffer.from(pk.entries[1].data)).dialogs[0].pages[0]), 'Nao tenha pressa.[F:F1 21]');
  assert.ok(get('model/c001.gmd').equals(Buffer.alloc(3000, 9)), 'arquivo não tocado continua igual');
  const hdr = cpk.headerRow;
  assert.strictEqual(hdr.ContentOffset + hdr.ContentSize, fs.statSync(path.join(game, 'CPK', 'EN.CPK')).size, 'ContentSize atualizado');
  fs.writeFileSync(path.join(tmp, 'patched.bmd'), get('event/e001.bmd'));
  fs.copyFileSync(path.join(game, 'CPK', 'EN.CPK'), path.join(tmp, 'patched.cpk'));
  cpk.close();
  assert.ok(fs.statSync(path.join(game, 'NTO_Tradutor_Backup')).isDirectory());
  const bkSize = fs.readdirSync(path.join(game, 'NTO_Tradutor_Backup', 'patches')).reduce((a, f) => a + fs.statSync(path.join(game, 'NTO_Tradutor_Backup', 'patches', f)).size, 0);
  assert.ok(bkSize < 4096, 'backup pequeno (só índice): ' + bkSize);

  // extrair de novo ainda mostra o texto original (lido com o índice do backup)
  const ex2 = await persona.extract(new GameContext(game), {});
  assert.ok(ex2.units.some(u => u.text === 'No way'));

  // gravar de novo com outra tradução (não acumula lixo no fim do arquivo)
  const size1 = fs.statSync(path.join(game, 'CPK', 'EN.CPK')).size;
  await persona.apply(new GameContext(game), (k) => (k === 'No way' ? 'Nem pensar' : undefined), {});
  const size2 = fs.statSync(path.join(game, 'CPK', 'EN.CPK')).size;
  assert.ok(size2 < size1, 'regravação parte do original');
  const cpk2 = new CpkFile(path.join(game, 'CPK', 'EN.CPK'));
  const ev2 = atlus.parseBmd(cpk2.read(cpk2.entries.find(e => e.path === 'event/e001.bmd')));
  assert.strictEqual(atlus.decodeText(ev2.dialogs[2].pages[1]), 'Nem pensar');
  assert.strictEqual(atlus.decodeText(ev2.dialogs[0].pages[1]), 'Where are you going?[F:F1 21]');
  cpk2.close();

  // restaurar
  new GameContext(game).restore();
  assert.strictEqual(sha(path.join(game, 'CPK', 'EN.CPK')), before.en, 'restauração byte a byte');
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-persona-'));
  testTextAndReloc(); console.log('ok texto/realocação/acentos');
  testBmdRoundTrip(tmp); console.log('ok BMD LE/BE');
  testLayla(); console.log('ok CRILAYLA');
  await testEngine(tmp); console.log('ok motor Persona (CPK)');
  console.log('ARQUIVOS:', tmp);
})().catch((e) => { console.error(e); process.exit(1); });
