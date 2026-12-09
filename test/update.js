'use strict';
// Jogo atualizado depois da tradução: o backup antigo não pode estragar os arquivos novos.
const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { GameContext } = require('../src/core/context');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nto-update-'));
const game = path.join(tmp, 'jogo');
fs.mkdirSync(game);
const pck = path.join(game, 'Jogo.pck');
const txt = path.join(game, 'dialogo.txt');
fs.writeFileSync(pck, Buffer.alloc(5000, 1));
fs.writeFileSync(txt, 'Hello');

// tradução: pacote com anexo e índice alterado + arquivo solto
let ctx = new GameContext(game);
ctx.patchInPlace('Jogo.pck', { regions: [{ at: 100, bytes: Buffer.alloc(32, 9) }], appends: [{ at: 5008, data: Buffer.alloc(300, 7) }] });
ctx.writeFile('dialogo.txt', 'Olá');

// sem atualização: reabrir mantém o backup e restaurar volta ao original
ctx = new GameContext(game);
assert.strictEqual(ctx.dropped.length, 0);
assert.ok(ctx.isPatched('Jogo.pck'));

// a Steam atualiza o jogo: pacote novo (maior) e diálogo novo
const novo = Buffer.alloc(9000, 3);
fs.writeFileSync(pck, novo);
fs.writeFileSync(txt, 'Hello v2');
ctx = new GameContext(game);
assert.deepStrictEqual(ctx.dropped.sort(), ['Jogo.pck', 'dialogo.txt']);
assert.ok(!ctx.isPatched('Jogo.pck'));
assert.strictEqual(ctx.readFile('dialogo.txt').toString(), 'Hello v2', 'lê o arquivo novo, não o backup antigo');
ctx.restore();
assert.ok(fs.readFileSync(pck).equals(novo), 'restaurar não mexe no pacote novo');
assert.strictEqual(fs.readFileSync(txt, 'utf8'), 'Hello v2');

// manifesto antigo (sem impressão digital) com arquivo do mesmo tamanho do original: descartado
ctx = new GameContext(game);
ctx.patchInPlace('Jogo.pck', { regions: [{ at: 10, bytes: Buffer.alloc(8, 5) }], appends: [{ at: 9008, data: Buffer.alloc(64, 6) }] });
const m = JSON.parse(fs.readFileSync(path.join(game, 'NTO_Tradutor_Backup', 'manifest.json'), 'utf8'));
delete m.patched['Jogo.pck'].after;
fs.writeFileSync(path.join(game, 'NTO_Tradutor_Backup', 'manifest.json'), JSON.stringify(m));
fs.writeFileSync(pck, Buffer.alloc(9000, 4)); // "atualização" que voltou ao mesmo tamanho
ctx = new GameContext(game);
assert.deepStrictEqual(ctx.dropped, ['Jogo.pck']);
assert.ok(!fs.existsSync(path.join(game, 'NTO_Tradutor_Backup')), 'backup vazio é removido');
console.log('ok jogo atualizado: backup antigo descartado sem estragar nada');
